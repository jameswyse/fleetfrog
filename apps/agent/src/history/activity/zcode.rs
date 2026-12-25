use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{clean, instant, tokens};
use super::super::zcode::{compaction, parts, tool_call, tools, user_prompt};
use super::super::zcode_database::session_key;
use super::{Emitted, Fact, Files, Outcome, SettingsInUse, Turn, line_count, shortened};
use crate::sha256_hex;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    turn: Option<Turn>,
    settings: SettingsInUse,
    recorded: bool,
}

fn files(tool: &Value) -> Option<Vec<Value>> {
    let display = &tool["display"];
    let mut files = Files::default();
    if display["kind"] == "file_diff" {
        files.add(
            display["filePath"].as_str()?,
            tokens(display, "additions")?,
            tokens(display, "deletions")?,
        );
    } else if tool["tool"] == "Write"
        && tool["output"]
            .as_str()?
            .starts_with("File created successfully at: ")
    {
        files.add(
            tool["input"]["file_path"].as_str()?,
            line_count(tool["input"]["content"].as_str()?),
            0,
        );
    }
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
                .and_then(|p| match p["trigger"].as_str()? {
                    "auto" | "reactive" => Some("automatic"),
                    "manual" => Some("requested"),
                    _ => None,
                });
            facts.push(
                Fact::new("compaction", &key, at)
                    .with("event", emitted.user)
                    .with("trigger", trigger)
                    .into_value(),
            );
            return;
        }
        if row["role"] == "user" && emitted.any && user_prompt(row) {
            if row["delivery"] == "guide" {
                let key = sha256_hex(row["id"].to_string().as_bytes());
                facts.push(
                    Fact::new("message", &key, at)
                        .with("turn", self.turn.as_ref().map(|turn| turn.id.as_str()))
                        .with("outcome", "delivered")
                        .into_value(),
                );
                return;
            }
            let text = parts(row)
                .filter_map(|p| p["text"].as_str())
                .collect::<String>();
            let id = sha256_hex(
                json!([row["time"]["created"], clean(&text)])
                    .to_string()
                    .as_bytes(),
            );
            let turn = Turn {
                id,
                event: emitted.user,
                at,
            };
            let final_state = &row["turn"];
            let outcome = match final_state["status"].as_str() {
                Some("completed") => Some("finished"),
                Some("cancelled") => Some("interrupted"),
                Some("error") => Some("failed"),
                _ => None,
            };
            if let Some(outcome) = outcome {
                facts.push(
                    turn.fact()
                        .time("until", instant(&final_state["completed"]))
                        .with("outcome", outcome)
                        .with("error", final_state["error"].as_str().map(shortened))
                        .into_value(),
                );
            }
            self.recorded = outcome.is_some();
            self.turn = Some(turn);
        }
        if row["role"] != "assistant" || row["kind"] == "timeline_event" {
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
        if !self.recorded
            && let Some(completed) = instant(&row["time"]["completed"])
            && row["finish"] != "tool-calls"
            && row["error"]["name"] != "StreamRecoveryDiscarded"
            && tools(row).next().is_none()
            && let Some(turn) = &self.turn
        {
            let outcome = if row["error"].is_null() {
                "finished"
            } else if row["error"]["data"]["turnResult"] == "cancelled" {
                "interrupted"
            } else {
                "failed"
            };
            facts.push(
                turn.fact()
                    .time("until", Some(completed))
                    .with("outcome", outcome)
                    .with(
                        "error",
                        row["error"]["data"]["message"]
                            .as_str()
                            .filter(|_| outcome == "failed")
                            .map(shortened),
                    )
                    .into_value(),
            );
        }
    }
}
