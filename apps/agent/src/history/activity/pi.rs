use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::content::{identifier, instant, tokens};
use super::super::pi::{entry_key, recorded_at, tool_call};
use super::{
    Call, Emitted, EmittedCall, Fact, Files, Outcome, SettingsInUse, Turn, Unread, changed_lines,
    shortened, update,
};
use crate::time::Utc;

const KNOWN_ROWS: [&str; 9] = [
    "branch_summary",
    "context_edit",
    "custom",
    "custom_message",
    "label",
    "model_change",
    "session",
    "session_info",
    "usage",
];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    turn: Option<Turn>,
    working: bool,
    worked_at: Option<Utc>,
    calls: BTreeMap<String, Call>,
}

fn failure(content: &Value) -> (Outcome, Option<i64>) {
    let status = content
        .as_array()
        .and_then(|blocks| blocks.last()?["text"].as_str())
        .and_then(|text| text.trim_end().lines().last())
        .unwrap_or_default();

    if let Some(code) = status.strip_prefix("Command exited with code ") {
        (Outcome::Failed, code.parse().ok())
    } else if status.starts_with("Command timed out after ") {
        (Outcome::TimedOut, None)
    } else if matches!(status, "Command aborted" | "Operation aborted") {
        (Outcome::Cancelled, None)
    } else {
        (Outcome::Failed, None)
    }
}

fn changed_files(patch: &Value) -> Option<Vec<Value>> {
    let (header, hunks) = patch.as_str()?.split_once("\n@@")?;
    let path = header.lines().last()?.strip_prefix("+++ ")?;
    let (added, removed) = changed_lines(hunks.lines());
    let mut files = Files::default();

    files.add(path, added, removed);
    files.into_option()
}

fn finished_at(start: Option<Utc>, recorded: Option<Utc>, duration: &Value) -> Option<Utc> {
    if let (Some(start), Some(recorded), Some(ms)) = (start, recorded, duration.as_i64())
        && ms >= 0
        && let Some(end) = start.millis().checked_add(ms)
        && end <= recorded.millis()
    {
        return Some(Utc::from_millis(end));
    }
    recorded
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let at = recorded_at(row);
        let message = &row["message"];

        match (row["type"].as_str(), message["role"].as_str()) {
            (Some("message"), Some("user")) => self.user(row, at, emitted, facts),
            (Some("message"), Some("assistant")) => self.assistant(row, at, emitted, facts),
            (Some("message"), Some("toolResult")) => self.tool(message, at, facts),
            (Some("message"), Some("system" | "bashExecution")) => (),
            (Some("message"), _) => {
                self.unread
                    .notice(&[&row["type"], &message["role"]], None, at, facts);
            }
            (Some("thinking_level_change"), _) => {
                update(&mut self.settings.current.effort, &row["thinkingLevel"]);
            }
            (Some("compaction"), _) => {
                if let Some(key) = entry_key(row) {
                    facts.push(
                        Fact::new("compaction", &key, at)
                            .with("event", emitted.user)
                            .with("before", tokens(row, "tokensBefore"))
                            .into_value(),
                    );
                }
            }
            (Some(kind), _) if KNOWN_ROWS.contains(&kind) => (),
            _ => self.unread.notice(&[&row["type"]], None, at, facts),
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn user(&mut self, row: &Value, at: Option<Utc>, emitted: &Emitted, facts: &mut Vec<Value>) {
        let sent = instant(&row["message"]["timestamp"]);

        if self.working
            && let Some(sent) = sent.filter(|sent| self.worked_at.is_some_and(|at| *sent < at))
        {
            facts.push(
                Fact::new("message", &sent.format_iso(), Some(sent))
                    .time("until", at)
                    .with("turn", self.turn_id())
                    .with("outcome", "delivered")
                    .into_value(),
            );
            return;
        }

        if self.working
            && let Some(unfinished) = &self.turn
        {
            facts.push(unfinished.fact().into_value());
        }

        self.turn = entry_key(row).map(|id| Turn {
            id,
            event: emitted.user,
            at,
        });
        self.working = true;
        self.calls.clear();
    }

    fn assistant(
        &mut self,
        row: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        let message = &row["message"];
        let stop = identifier(&message["stopReason"]);

        for EmittedCall { id, event, .. } in &emitted.calls {
            self.calls.insert(id.clone(), Call { event: *event, at });
        }

        self.worked_at = at;
        self.settings.record(at, facts);

        if let Some(key) = entry_key(row)
            && let Some(stop) = stop.filter(|stop| !matches!(*stop, "stop" | "toolUse"))
        {
            facts.push(
                Fact::new("response", &key, at)
                    .with("event", emitted.any.then_some(emitted.first))
                    .with("turn", self.turn_id())
                    .with("stop", stop)
                    .into_value(),
            );
        }

        let outcome = match stop {
            Some("stop" | "length") => Some("finished"),
            Some("aborted") => Some("interrupted"),
            Some("error") => Some("failed"),
            _ => None,
        };

        self.working = outcome.is_none();

        if let Some(outcome) = outcome
            && let Some(turn) = &self.turn
        {
            let error = message["errorMessage"]
                .as_str()
                .filter(|_| outcome == "failed");

            facts.push(
                turn.fact()
                    .time("until", at)
                    .with("outcome", outcome)
                    .with("error", error.map(shortened))
                    .into_value(),
            );
        }
    }

    fn tool(&mut self, message: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        self.worked_at = at;

        let Some(id) = tool_call(&message["toolCallId"]) else {
            return;
        };
        let call = self.calls.remove(&id);
        let details = &message["details"];
        let (outcome, code) = if message["isError"] == true {
            failure(&message["content"])
        } else {
            (Outcome::Ok, None)
        };

        let start = call.as_ref().and_then(|call| call.at);
        facts.push(
            Fact::new("tool", &id, start)
                .with("event", call.as_ref().map(|call| call.event))
                .time("until", finished_at(start, at, &message["durationMs"]))
                .with("turn", self.turn_id())
                .outcome(outcome)
                .exit_code(code)
                .flag("shortened", details["truncation"]["truncated"] == true)
                .with("files", changed_files(&details["patch"]))
                .into_value(),
        );
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn pi_falls_back_to_the_result_time_for_an_unusable_duration() {
        let start = Some(Utc::from_millis(100));
        let recorded = Some(Utc::from_millis(500));
        for duration in [Value::Null, json!(-1), json!(401), json!(i64::MAX)] {
            assert_eq!(finished_at(start, recorded, &duration), recorded);
        }
        assert_eq!(finished_at(None, recorded, &json!(50)), recorded);
        assert_eq!(finished_at(start, None, &json!(50)), None);
        assert_eq!(finished_at(start, recorded, &json!(0)), start);
    }
}
