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
                Some(TurnEvent::Finish(time))
            } else {
                None
            }
        }
        _ => None,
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
            Some(TurnEvent::Finish(record.time("created_at")))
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
}
