use std::path::{Path, PathBuf};

use super::parse::{parse_pi_record, pi_status, pi_turn_event};
use crate::files::{LogSummary, SummaryTracker, child_paths, modified_ms, read_first_record};
use crate::json::Fields;
use crate::model::{Agent, ContextUsage, EntryKind, JsonObject, Session, SessionStatus};
use crate::text::{last_summary, one_line, truncate};

fn reduce(summary: &mut LogSummary, record: &JsonObject) {
    match record.str("type") {
        Some("session_info") => {
            summary.title = record
                .str("name")
                .map(one_line)
                .filter(|name| !name.is_empty());
        }
        Some("model_change") => {
            summary.model = record.non_empty_str("modelId").map(str::to_string);
        }
        Some("thinking_level_change") => {
            if let Some(level) = record.non_empty_str("thinkingLevel") {
                summary.set_thinking(Some(level));
            }
        }
        Some("message") => {
            let message = record.object("message");
            if let Some(model) = message.non_empty_str("model") {
                summary.model = Some(model.to_string());
            }
            if message.str("role") == Some("assistant")
                && !matches!(message.str("stopReason"), Some("aborted" | "error"))
            {
                let usage = message.object("usage");
                let tokens = usage
                    .u64("totalTokens")
                    .filter(|&total| total > 0)
                    .unwrap_or_else(|| {
                        ["input", "output", "cacheRead", "cacheWrite"]
                            .into_iter()
                            .filter_map(|key| usage.u64(key))
                            .fold(0, u64::saturating_add)
                    });
                if tokens > 0 {
                    summary.context = Some(ContextUsage {
                        tokens,
                        window: None,
                    });
                }
            }
        }
        Some("compaction" | "branch_summary") => summary.context = None,
        _ => {}
    }
    if let Some(status) = pi_status(record) {
        summary.status = Some(status);
    }
    if let Some(event) = pi_turn_event(record) {
        summary.turn.apply(event);
    }
    let entries = parse_pi_record(record);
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

pub struct PiDiscovery {
    tracker: SummaryTracker,
}

impl PiDiscovery {
    pub fn new() -> Self {
        Self {
            tracker: SummaryTracker::new(reduce),
        }
    }

    pub fn summarize_log(&mut self, path: &Path) -> LogSummary {
        self.tracker.summarize(path)
    }

    /// Pi stores logs under one encoded-cwd directory per project.
    /// Also accept files directly in the root for a custom session directory.
    pub fn discover(&mut self, root: &Path, now: f64, window_ms: f64) -> Vec<Session> {
        let paths: Vec<PathBuf> = child_paths(root)
            .flat_map(|path| {
                if path.is_dir() {
                    child_paths(&path).collect()
                } else {
                    vec![path]
                }
            })
            .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
            .collect();
        let sessions = paths
            .into_iter()
            .filter_map(|path| {
                let updated_at = modified_ms(&path).filter(|time| *time >= now - window_ms)?;
                let header = read_first_record(&path)?;
                if header.str("type") != Some("session") {
                    return None;
                }
                let id = header.non_empty_str("id")?;
                let summary = self.summarize_log(&path);
                Some(Session {
                    // Custom IDs can be reused across projects (or log files).
                    key: format!("pi:{}", path.display()),
                    agent: Agent::Pi,
                    id: id.to_string(),
                    title: summary
                        .title
                        .or(summary.first_user_message)
                        .unwrap_or_else(|| id.to_string()),
                    cwd: header.str("cwd").unwrap_or("").to_string(),
                    status: summary.status.unwrap_or(SessionStatus::Unknown),
                    updated_at,
                    started_at: header.time("timestamp"),
                    turn: summary.turn,
                    log_path: Some(path),
                    // parentSession is a fork source, not a running subagent.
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
    use crate::test_support::{TempDir, append};
    use dot::json::{Value, json};
    use std::fs;

    fn line(value: Value) -> String {
        format!("{value}\n")
    }

    #[test]
    fn discovers_and_follows_pi_sessions() {
        let home = TempDir::new();
        let dir = home.path().join("--w-project--");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("2025-01-01_abc.jsonl");
        fs::write(
            &path,
            line(json!({
                "type": "session", "version": 3, "id": "abc", "cwd": "/w/project",
                "timestamp": "2025-01-01T00:00:00Z"
            })) + &line(json!({"type": "model_change", "modelId": "model-a"}))
                + &line(json!({"type": "thinking_level_change", "thinkingLevel": "medium"}))
                + &line(json!({"type": "message", "message": {
                    "role": "user", "content": " \n "
                }}))
                + &line(json!({"type": "message", "message": {
                    "role": "user", "content": [{"type": "text", "text": "hello\nthere"}]
                }})),
        )
        .unwrap();
        let mut discovery = PiDiscovery::new();
        let mut discover = |window| discovery.discover(home.path(), now_ms(), window);
        let session = discover(3_600_000.0).pop().unwrap();
        assert_eq!(session.agent, Agent::Pi);
        assert_eq!(session.key, format!("pi:{}", path.display()));
        assert_eq!(session.cwd, "/w/project");
        assert_eq!(session.title, "hello there");
        assert_eq!(session.status, SessionStatus::Running);
        assert_eq!(session.model.as_deref(), Some("model-a"));
        assert_eq!(session.thinking.as_deref(), Some("medium"));
        assert_eq!(session.last.as_deref(), Some("hello there"));
        assert!(session.started_at.is_some());
        assert_eq!(session.log_path.as_deref(), Some(path.as_path()));
        append(
            &path,
            line(
                json!({"type": "message", "message": {"role": "user", "content": "later prompt"}}),
            )
            .as_bytes(),
        );
        assert_eq!(discover(3_600_000.0).pop().unwrap().title, "hello there");
        append(
            &path,
            (line(json!({"type": "session_info", "name": "Named\nsession"}))
                + &line(json!({"type": "thinking_level_change", "thinkingLevel": "off"}))
                + &line(json!({"type": "message", "message": {
                    "role": "assistant", "model": "model-b", "stopReason": "stop",
                    "content": [{"type": "text", "text": "done"}],
                    "usage": {"totalTokens": 42_000, "input": 400}
                }}))
                + &line(json!({"type": "custom", "data": "x".repeat(300 * 1024)})))
                .as_bytes(),
        );
        let session = discover(3_600_000.0).pop().unwrap();
        assert_eq!(session.title, "Named session");
        assert_eq!(session.status, SessionStatus::Idle);
        assert_eq!(session.model.as_deref(), Some("model-b"));
        assert_eq!(session.thinking.as_deref(), Some("off"));
        assert_eq!(
            session.context,
            Some(ContextUsage {
                tokens: 42_000,
                window: None
            })
        );
        assert_eq!(session.last.as_deref(), Some("done"));
        append(
            &path,
            line(json!({"type": "session_info", "name": "  "})).as_bytes(),
        );
        assert_eq!(discover(3_600_000.0).pop().unwrap().title, "hello there");
        assert!(discover(-1.0).is_empty());
    }

    #[test]
    fn ignores_failed_pi_usage_and_clears_pre_compaction_context() {
        let mut summary = LogSummary::default();
        for (record, expected) in [
            (
                json!({"type": "message", "message": {
                    "role": "assistant", "stopReason": "stop",
                    "usage": {"input": 100, "output": 50, "cacheRead": 200, "cacheWrite": 400}
                }}),
                Some(750),
            ),
            (
                json!({"type": "message", "message": {
                    "role": "assistant", "stopReason": "aborted", "usage": {"totalTokens": 800}
                }}),
                Some(750),
            ),
            (json!({"type": "compaction", "tokensBefore": 800}), None),
        ] {
            reduce(&mut summary, &crate::test_support::object(record));
            assert_eq!(summary.context.map(|context| context.tokens), expected);
        }
    }

    #[test]
    fn keeps_sessions_with_the_same_custom_id_in_the_tree() {
        let root = TempDir::new();
        for project in ["alpha", "beta"] {
            let dir = root.path().join(project);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("session.jsonl"),
                line(json!({"type": "session", "id": "shared", "cwd": format!("/w/{project}")})),
            )
            .unwrap();
        }
        let mut discovery = PiDiscovery::new();
        let sessions = discovery.discover(root.path(), now_ms(), 3_600_000.0);
        assert_eq!(sessions.len(), 2);
        assert!(sessions.iter().all(|session| session.id == "shared"));
        assert_ne!(sessions[0].key, sessions[1].key);
        let rows = crate::sessions::to_rows(&sessions);
        assert_eq!(crate::sessions::session_indices(&rows).len(), 2);
        // Keys must also stay stable across refreshes.
        assert_eq!(
            sessions,
            discovery.discover(root.path(), now_ms(), 3_600_000.0)
        );
    }

    #[test]
    fn skips_invalid_logs_and_retries_partial_headers() {
        let home = TempDir::new();
        fs::write(home.path().join("invalid.jsonl"), "{}\n").unwrap();
        fs::write(home.path().join("ignore.txt"), "{}\n").unwrap();
        let path = home.path().join("session.jsonl");
        let header = line(json!({"type": "session", "id": "abc", "cwd": "/w"}));
        fs::write(&path, &header.as_bytes()[..10]).unwrap();
        let mut discovery = PiDiscovery::new();
        assert!(
            discovery
                .discover(home.path(), now_ms(), 3_600_000.0)
                .is_empty()
        );
        append(&path, &header.as_bytes()[10..]);
        let sessions = discovery.discover(home.path(), now_ms(), 3_600_000.0);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, SessionStatus::Unknown);
        assert_eq!(sessions[0].thinking, None);
        assert!(
            discovery
                .discover(&home.path().join("missing"), now_ms(), 3_600_000.0)
                .is_empty()
        );
    }
}
