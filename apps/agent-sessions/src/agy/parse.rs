use crate::js;
use crate::json::{Fields, objects};
use crate::model::{EntryKind, JsonObject, LogEntry, SessionStatus, TurnEvent};
use crate::text::sanitize;

/// Extracts the inner text of `<USER_REQUEST>...</USER_REQUEST>` when present.
pub fn extract_user_request(content: &str) -> &str {
    const START: &str = "<USER_REQUEST>";
    const END: &str = "</USER_REQUEST>";
    if let Some(after_start) = content.find(START).map(|i| &content[i + START.len()..])
        && let Some(end) = after_start.find(END)
    {
        return after_start[..end].trim();
    }
    content.trim()
}

pub fn agy_status(record: &JsonObject) -> Option<SessionStatus> {
    let status = record.str("status");
    match record.str("type")? {
        "USER_INPUT" => Some(SessionStatus::Running),
        "PLANNER_RESPONSE" => match status {
            Some("WAITING" | "WAITING_FOR_USER") => Some(SessionStatus::Waiting),
            Some("RUNNING" | "PENDING" | "GENERATING") => Some(SessionStatus::Running),
            Some("ERROR" | "FAILED" | "CANCELED" | "CANCELLED") => Some(SessionStatus::Idle),
            _ => {
                let has_tools = !record.array("tool_calls").is_empty();
                Some(if has_tools {
                    SessionStatus::Running
                } else {
                    SessionStatus::Idle
                })
            }
        },
        _ => match status {
            Some("WAITING" | "WAITING_FOR_USER") => Some(SessionStatus::Waiting),
            Some("RUNNING" | "PENDING" | "DONE") => Some(SessionStatus::Running),
            Some("ERROR" | "FAILED" | "CANCELED" | "CANCELLED") => Some(SessionStatus::Idle),
            _ => None,
        },
    }
}

pub fn agy_turn_event(record: &JsonObject) -> Option<TurnEvent> {
    let time = record.time("created_at");
    match record.str("type")? {
        "USER_INPUT" => Some(TurnEvent::Start(time)),
        "PLANNER_RESPONSE" => {
            let has_tools = !record.array("tool_calls").is_empty();
            let finished = matches!(
                record.str("status"),
                Some("DONE" | "ERROR" | "FAILED" | "CANCELED" | "CANCELLED")
            );
            if finished && !has_tools {
                Some(TurnEvent::Response(time))
            } else {
                None
            }
        }
        _ => match record.str("status") {
            Some("ERROR" | "FAILED" | "CANCELED" | "CANCELLED") => Some(TurnEvent::Response(time)),
            _ => None,
        },
    }
}

pub fn parse_agy_record(record: &JsonObject) -> Vec<LogEntry> {
    let time = record.time("created_at");
    match record.str("type") {
        Some("USER_INPUT") => {
            let text = record
                .str("content")
                .map(extract_user_request)
                .unwrap_or("");
            if text.is_empty() {
                Vec::new()
            } else {
                vec![LogEntry::new(time, EntryKind::User, sanitize(text))]
            }
        }
        Some("PLANNER_RESPONSE") => {
            let mut entries = Vec::new();
            if let Some(thinking) = record.non_empty_str("thinking") {
                entries.push(LogEntry::new(time, EntryKind::Thinking, sanitize(thinking)));
            }
            if let Some(response) = record
                .non_empty_str("response")
                .or_else(|| record.non_empty_str("content"))
            {
                entries.push(LogEntry::new(
                    time,
                    EntryKind::Assistant,
                    sanitize(response),
                ));
            }
            for call in objects(record.array("tool_calls")) {
                let name = call.str("name").unwrap_or("tool");
                let args = call.get("args").map_or_else(|| "{}".into(), js::stringify);
                entries.push(LogEntry::titled(
                    time,
                    EntryKind::Tool,
                    sanitize(name),
                    sanitize(&args),
                ));
            }
            if let Some(error) = record.non_empty_str("error") {
                entries.push(LogEntry::new(time, EntryKind::Error, sanitize(error)));
            }
            entries
        }
        Some(_) => {
            let Some(content) = record.non_empty_str("content") else {
                return Vec::new();
            };
            let is_error = matches!(record.str("status"), Some("ERROR" | "FAILED"))
                || record
                    .get("exit_code")
                    .and_then(dot::json::Value::as_f64)
                    .is_some_and(|code| code != 0.0);
            vec![LogEntry::new(
                time,
                if is_error {
                    EntryKind::Error
                } else {
                    EntryKind::Result
                },
                sanitize(content),
            )]
        }
        None => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::object;
    use dot::json::json;

    #[test]
    fn extracts_user_request_tag_when_present() {
        assert_eq!(
            extract_user_request(
                "<USER_REQUEST>\nhello world\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nmeta\n</ADDITIONAL_METADATA>"
            ),
            "hello world"
        );
        assert_eq!(extract_user_request("plain prompt"), "plain prompt");
    }

    #[test]
    fn parses_planner_response_with_thinking_and_tool_calls() {
        let record = object(json!({
            "step_index": 1,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": "2026-12-26T12:47:28Z",
            "model": "gemini-4-neon-low",
            "thinking": "checking files",
            "tool_calls": [
                {"name": "run_command", "args": {"CommandLine": "ls"}}
            ]
        }));
        assert_eq!(agy_status(&record), Some(SessionStatus::Running));
        assert_eq!(agy_turn_event(&record), None);
        assert_eq!(
            parse_agy_record(&record),
            [
                LogEntry::new(
                    record.time("created_at"),
                    EntryKind::Thinking,
                    "checking files"
                ),
                LogEntry::titled(
                    record.time("created_at"),
                    EntryKind::Tool,
                    "run_command",
                    r#"{"CommandLine":"ls"}"#
                ),
            ]
        );
    }

    #[test]
    fn finishes_turn_on_final_planner_response() {
        let record = object(json!({
            "step_index": 4,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": "2026-12-26T12:48:00Z",
            "response": "All done."
        }));
        assert_eq!(agy_status(&record), Some(SessionStatus::Idle));
        assert_eq!(
            agy_turn_event(&record),
            Some(TurnEvent::Response(record.time("created_at")))
        );
        assert_eq!(
            parse_agy_record(&record),
            [LogEntry::new(
                record.time("created_at"),
                EntryKind::Assistant,
                "All done."
            )]
        );
    }

    #[test]
    fn parses_tool_result_and_errors() {
        let ok = object(json!({
            "type": "GENERIC",
            "status": "DONE",
            "exit_code": 0,
            "content": "ok"
        }));
        assert_eq!(agy_status(&ok), Some(SessionStatus::Running));
        assert_eq!(
            parse_agy_record(&ok),
            [LogEntry::new(None, EntryKind::Result, "ok")]
        );

        let failed = object(json!({
            "type": "GENERIC",
            "status": "DONE",
            "exit_code": 1,
            "content": "boom"
        }));
        assert_eq!(
            parse_agy_record(&failed),
            [LogEntry::new(None, EntryKind::Error, "boom")]
        );
    }

    #[test]
    fn resumes_turn_timer_after_background_wakeup() {
        let mut turn = crate::model::TurnTiming::default();
        let user = object(json!({
            "type": "USER_INPUT",
            "status": "DONE",
            "created_at": 1_000,
            "content": "run task"
        }));
        turn.apply(agy_turn_event(&user).unwrap());

        let interim = object(json!({
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": 4_000,
            "response": "waiting on background task"
        }));
        turn.apply(agy_turn_event(&interim).unwrap());
        assert_eq!(agy_status(&interim), Some(SessionStatus::Idle));

        let wakeup = object(json!({
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "created_at": 8_000,
            "content": "background task finished"
        }));
        let status = agy_status(&wakeup).unwrap();
        assert_eq!(status, SessionStatus::Running);
        assert_eq!(agy_turn_event(&wakeup), None);

        let session = crate::model::Session {
            key: "agy:1".into(),
            agent: crate::model::Agent::Agy,
            id: "1".into(),
            title: "t".into(),
            cwd: String::new(),
            status,
            updated_at: 8_000.0,
            started_at: Some(1_000.0),
            turn,
            log_path: None,
            parent_key: None,
            model: None,
            thinking: None,
            context: None,
            last: None,
        };
        assert_eq!(session.turn_elapsed(10_000.0), Some(9_000.0));

        let final_response = object(json!({
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": 12_000,
            "response": "all done"
        }));
        let mut session = session;
        session.turn.apply(agy_turn_event(&final_response).unwrap());
        session.status = agy_status(&final_response).unwrap();
        assert_eq!(session.status, SessionStatus::Idle);
        assert_eq!(session.turn_elapsed(15_000.0), Some(11_000.0));
    }

    #[test]
    fn marks_generic_error_or_canceled_as_idle_and_allows_retry() {
        for terminal in ["ERROR", "FAILED", "CANCELED", "CANCELLED"] {
            let record = object(json!({
                "type": "GENERIC",
                "status": terminal,
                "created_at": 5_000,
                "content": "failed"
            }));
            assert_eq!(agy_status(&record), Some(SessionStatus::Idle));
            assert_eq!(
                agy_turn_event(&record),
                Some(TurnEvent::Response(Some(5_000.0)))
            );
        }

        let retry = object(json!({
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": 6_000,
            "tool_calls": [{"name": "run_command", "args": {"CommandLine": "true"}}]
        }));
        assert_eq!(agy_status(&retry), Some(SessionStatus::Running));
        assert_eq!(agy_turn_event(&retry), None);
    }
}
