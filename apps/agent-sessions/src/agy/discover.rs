use std::path::Path;

use dot::sqlite::ReadOnlyDatabase;

use super::parse::{agy_status, agy_turn_event, parse_agy_record};
use crate::files::{LogSummary, SummaryTracker, child_paths, modified_ms, read_first_record};
use crate::json::Fields;
use crate::model::{Agent, ContextUsage, EntryKind, JsonObject, Session, SessionStatus};
use crate::text::{last_summary, truncate};

fn workspace_path(db: &ReadOnlyDatabase, id: &str) -> Option<String> {
    let json = db.query_text(
        "SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?1",
        id,
    )?;
    let uris = dot::json::from_str::<dot::json::Value>(&json).ok()?;
    uris.as_array()?
        .iter()
        .find_map(|uri| dot::file_uri::local_path(uri.as_str()?))
}

fn reduce(summary: &mut LogSummary, record: &JsonObject) {
    if record.str("type") == Some("PLANNER_RESPONSE") {
        if let Some(model) = record.non_empty_str("model") {
            let (model, effort) = match model.rsplit_once('-') {
                Some((name, level @ ("low" | "medium" | "high" | "xhigh"))) if !name.is_empty() => {
                    (name, Some(level))
                }
                _ => (model, None),
            };
            summary.model = Some(model.to_string());
            summary.set_thinking(effort);
        }
        let tokens = ["input_tokens", "cache_read_tokens", "output_tokens"]
            .into_iter()
            .filter_map(|key| record.u64(key))
            .fold(0u64, u64::saturating_add);
        if tokens > 0 {
            summary.context = Some(ContextUsage {
                tokens,
                window: None,
            });
        }
    }
    if let Some(status) = agy_status(record) {
        summary.status = Some(status);
    }
    if let Some(event) = agy_turn_event(record) {
        summary.turn.apply(event);
    }
    let entries = parse_agy_record(record);
    if let Some(last) = last_summary(&entries) {
        if summary.first_user_message.is_none()
            && matches!(entries.as_slice(), [entry] if entry.kind == EntryKind::User)
            && !last.is_empty()
        {
            summary.first_user_message = Some(truncate(&last, 120));
        }
        summary.last = Some(last);
    }
}

pub struct AgyDiscovery {
    tracker: SummaryTracker,
}

impl AgyDiscovery {
    pub fn new() -> Self {
        Self {
            tracker: SummaryTracker::new(reduce),
        }
    }

    pub fn summarize_log(&mut self, path: &Path) -> LogSummary {
        self.tracker.summarize(path)
    }

    /// Antigravity CLI stores transcripts at
    /// `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`.
    pub fn discover(&mut self, app_data_dir: &Path, now: f64, window_ms: f64) -> Vec<Session> {
        let brain_dir = app_data_dir.join("brain");
        let db = ReadOnlyDatabase::open(&app_data_dir.join("conversation_summaries.db"));
        let sessions = child_paths(&brain_dir)
            .filter(|dir| dir.is_dir())
            .filter_map(|dir| {
                let id = dir.file_name()?.to_string_lossy().into_owned();
                let path = dir.join(".system_generated/logs/transcript.jsonl");
                let updated_at = modified_ms(&path).filter(|time| *time >= now - window_ms)?;
                let first = read_first_record(&path)?;
                let summary = self.summarize_log(&path);
                Some(Session {
                    key: format!("agy:{id}"),
                    agent: Agent::Agy,
                    title: summary
                        .title
                        .or(summary.first_user_message)
                        .unwrap_or_else(|| id.clone()),
                    cwd: db
                        .as_ref()
                        .and_then(|db| workspace_path(db, &id))
                        .unwrap_or_default(),
                    id,
                    status: summary.status.unwrap_or(SessionStatus::Unknown),
                    updated_at,
                    started_at: first.time("created_at"),
                    turn: summary.turn,
                    log_path: Some(path),
                    parent_key: None,
                    model: summary.model,
                    thinking: summary.thinking,
                    context: summary.context,
                    last: summary.last,
                })
            })
            .collect();
        self.tracker.prune();
        sessions
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::now_ms;
    use crate::test_support::{TempDir, append, object};
    use dot::json::{Value, json};
    use std::fs;

    fn line(value: Value) -> String {
        format!("{value}\n")
    }

    #[test]
    fn groups_active_sessions_by_workspace() {
        use crate::sessions::{Row, filter_sessions, to_rows};

        let app = TempDir::new();
        dot::sqlite::create_fixture(
            &app.path().join("conversation_summaries.db"),
            r#"CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT);
               INSERT INTO conversation_summaries VALUES
               ('a', '["file:///tmp/one%20project"]'),
               ('b', '["file:///tmp/two"]'),
               ('c', '["file:///tmp/two"]');"#,
        );
        for id in ["a", "b", "c"] {
            let logs = app
                .path()
                .join("brain")
                .join(id)
                .join(".system_generated/logs");
            fs::create_dir_all(&logs).unwrap();
            fs::write(
                logs.join("transcript.jsonl"),
                line(json!({"type":"USER_INPUT","content":"go"})),
            )
            .unwrap();
        }
        let sessions = AgyDiscovery::new().discover(app.path(), now_ms(), 60_000.0);
        let rows = to_rows(&filter_sessions(sessions, false));
        let projects: Vec<_> = rows
            .iter()
            .filter_map(|row| match row {
                Row::Project { cwd, sessions } => Some((cwd.as_str(), *sessions)),
                Row::Session(_) => None,
            })
            .collect();
        assert_eq!(projects, [("/tmp/one project", 1), ("/tmp/two", 2)]);
    }

    #[test]
    fn tracks_effort_across_agy_model_changes() {
        let mut summary = LogSummary::default();
        for (model, name, effort) in [
            ("gemini-4-neon-high", "gemini-4-neon", Some("high")),
            (
                "gemini-4-hydrogen-medium",
                "gemini-4-hydrogen",
                Some("medium"),
            ),
            ("gemini-4-neon-preview", "gemini-4-neon-preview", None),
        ] {
            reduce(
                &mut summary,
                &object(json!({"type": "PLANNER_RESPONSE", "model": model})),
            );
            assert_eq!(summary.model.as_deref(), Some(name));
            assert_eq!(summary.thinking.as_deref(), effort);
        }
    }

    #[test]
    fn discovers_and_follows_agy_sessions() {
        let app_data = TempDir::new();
        let logs_dir = app_data
            .path()
            .join("brain/conv-123/.system_generated/logs");
        fs::create_dir_all(&logs_dir).unwrap();
        let path = logs_dir.join("transcript.jsonl");
        fs::write(
            &path,
            line(json!({
                "step_index": 0,
                "source": "USER_EXPLICIT",
                "type": "USER_INPUT",
                "status": "DONE",
                "created_at": "2026-12-26T12:47:28Z",
                "content": "<USER_REQUEST>\nadd agy support\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>"
            })) + &line(json!({
                "step_index": 1,
                "source": "MODEL",
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "created_at": "2026-12-26T12:47:30Z",
                "model": "gemini-4-neon-low",
                "input_tokens": 1000,
                "cache_read_tokens": 500,
                "output_tokens": 200,
                "thinking": "planning",
                "tool_calls": [{"name": "read_file", "args": {"Path": "/tmp/a"}}]
            })),
        )
        .unwrap();

        let mut discovery = AgyDiscovery::new();
        let session = discovery
            .discover(app_data.path(), now_ms(), 3_600_000.0)
            .pop()
            .unwrap();
        assert_eq!(session.agent, Agent::Agy);
        assert!(session.cwd.is_empty());
        assert!(!app_data.path().join("conversation_summaries.db").exists());
        assert_eq!(session.key, "agy:conv-123");
        assert_eq!(session.id, "conv-123");
        assert_eq!(session.title, "add agy support");
        assert_eq!(session.status, SessionStatus::Running);
        assert_eq!(session.model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(session.thinking.as_deref(), Some("low"));
        assert_eq!(
            session.context,
            Some(ContextUsage {
                tokens: 1700,
                window: None
            })
        );
        assert!(session.started_at.is_some());
        assert_eq!(session.log_path.as_deref(), Some(path.as_path()));

        append(
            &path,
            line(json!({
                "step_index": 2,
                "source": "MODEL",
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "created_at": "2026-12-26T12:48:00Z",
                "model": "gemini-4-neon-xhigh",
                "response": "Done!"
            }))
            .as_bytes(),
        );
        let session = discovery
            .discover(app_data.path(), now_ms(), 3_600_000.0)
            .pop()
            .unwrap();
        assert_eq!(session.status, SessionStatus::Idle);
        assert_eq!(session.model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(session.thinking.as_deref(), Some("xhigh"));
        assert_eq!(session.last.as_deref(), Some("Done!"));
        assert_eq!(session.turn_elapsed(now_ms()), Some(32_000.0));
        assert!(
            discovery
                .discover(app_data.path(), now_ms(), -1.0)
                .is_empty()
        );
    }
}
