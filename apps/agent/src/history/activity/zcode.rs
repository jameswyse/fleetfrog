use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{clean, instant, tokens};
use super::super::zcode::{compaction, parts, tool_call, tools};
use super::super::zcode_database::session_key;
use super::{Emitted, Fact, Files, Outcome, SettingsInUse, Turn, shortened};
use crate::sha256_hex;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    turn: Option<Turn>,
    settings: SettingsInUse,
}

fn files(tool: &Value) -> Option<Vec<Value>> {
    let display = &tool["display"];
    if display["kind"] != "file_diff" {
        return None;
    }
    let mut files = Files::default();
    files.add(
        display["filePath"].as_str()?,
        tokens(display, "additions")?,
        tokens(display, "deletions")?,
    );
    files.into_option()
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let at = instant(&row["time"]["created"]);
        if compaction(row) {
            let key = sha256_hex(
                json!([row["time"]["created"], row["id"]])
                    .to_string()
                    .as_bytes(),
            );
            let trigger = parts(row)
                .find(|p| p["type"] == "compaction")
                .and_then(|p| p["auto"].as_bool())
                .map(|auto| if auto { "automatic" } else { "requested" });
            facts.push(
                Fact::new("compaction", &key, at)
                    .with("event", emitted.user)
                    .with("trigger", trigger)
                    .into_value(),
            );
            return;
        }
        if let Some(event) = emitted.user {
            let text = parts(row)
                .filter_map(|p| p["text"].as_str())
                .collect::<String>();
            let id = sha256_hex(
                json!([row["time"]["created"], clean(&text)])
                    .to_string()
                    .as_bytes(),
            );
            self.turn = Some(Turn {
                id,
                event: Some(event),
                at,
            });
        }
        if row["role"] != "assistant" || row["semantics"]["kind"] == "timeline_event" {
            return;
        }
        self.settings.current.version = row["version"].as_str().map(shortened);
        self.settings.current.mode = row["mode"].as_str().map(shortened);
        self.settings.current.effort = row["reasoningLevel"].as_str().map(shortened);
        self.settings.record(at, facts);
        let turn = self.turn.as_ref().map(|turn| turn.id.as_str());
        for tool in tools(row) {
            let Some(call) = tool_call(tool) else {
                continue;
            };
            let start = instant(&tool["time"]["start"]).or(at);
            let end = instant(&tool["time"]["end"]);
            let event = emitted.calls.iter().find(|c| c.id == call).map(|c| c.event);
            if let Some(child) = tool["child"].as_str() {
                facts.push(
                    Fact::new("subagent", &session_key(child), start)
                        .with("turn", turn)
                        .with("event", event)
                        .with("call", &call)
                        .into_value(),
                );
            }
            let outcome = match tool["status"].as_str() {
                Some("completed") if tool["failed"] != true => Outcome::Ok,
                Some("completed" | "error") => Outcome::Failed,
                _ => continue,
            };
            facts.push(
                Fact::new("tool", &call, start)
                    .with("event", event)
                    .with("turn", turn)
                    .time("until", end)
                    .outcome(outcome)
                    .flag("background", tool["background"] == true)
                    .flag("shortened", tool["truncated"] == true)
                    .with(
                        "files",
                        (outcome == Outcome::Ok).then(|| files(tool)).flatten(),
                    )
                    .with("error", tool["error"].as_str().map(shortened))
                    .into_value(),
            );
        }
        if let Some(completed) = instant(&row["time"]["completed"])
            && row["finish"] != "tool-calls"
            && tools(row).next().is_none()
            && let Some(turn) = self.turn.take()
        {
            let outcome = if row["error"].is_null() {
                "finished"
            } else {
                "failed"
            };
            facts.push(
                turn.fact()
                    .time("until", Some(completed))
                    .with("outcome", outcome)
                    .with("error", row["error"]["message"].as_str().map(shortened))
                    .into_value(),
            );
        }
    }
}
