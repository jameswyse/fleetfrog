use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{clean, identifier, instant};
use super::super::opencode::{answered_at, created, started_at, tool_call, tools};
use super::{Emitted, Fact, Files, Outcome, SettingsInUse, Turn, Unread, shortened, update};
use crate::sha256_hex;
use crate::time::Utc;

const KNOWN_ROWS: [&str; 7] = [
    "agent-switched",
    "location-switched",
    "model-switched",
    "shell",
    "skill",
    "synthetic",
    "system",
];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    turn: Option<Turn>,
    working: bool,
}

fn turn_id(prompt: &Value) -> String {
    let text = clean(prompt["text"].as_str().unwrap_or_default());

    sha256_hex(
        json!([prompt["time"]["created"], text])
            .to_string()
            .as_bytes(),
    )
}

fn outcome(state: &Value) -> Option<Outcome> {
    let metadata = &state["metadata"];

    match state["status"].as_str()? {
        "completed" if metadata["exit"].as_i64().unwrap_or(0) == 0 => Some(Outcome::Ok),
        "completed" => Some(Outcome::Failed),
        "error" if metadata["interrupted"] == true => Some(Outcome::Cancelled),
        "error" if state["error"]["type"] == "aborted" => Some(Outcome::Denied),
        "error" => Some(Outcome::Failed),
        _ => None,
    }
}

fn changed_files(metadata: &Value) -> Option<Vec<Value>> {
    let mut files = Files::default();

    for file in metadata["files"].as_array().into_iter().flatten() {
        if let Some(path) = file["file"].as_str() {
            let lines = |name: &str| file[name].as_u64().unwrap_or(0);

            files.add(path, lines("additions"), lines("deletions"));
        }
    }
    files.into_option()
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let data = &row["data"];
        let at = created(data);

        match row["type"].as_str() {
            Some("user") => self.user(row, at, emitted, facts),
            Some("assistant") => self.assistant(row, emitted, facts),
            Some("compaction") => {
                if let (Some(key), Some(event)) = (identifier(&row["id"]), emitted.user) {
                    let trigger = match data["reason"].as_str() {
                        Some("auto") => Some("automatic"),
                        Some("manual") => Some("requested"),
                        _ => None,
                    };

                    facts.push(
                        Fact::new("compaction", key, at)
                            .with("event", event)
                            .with("trigger", trigger)
                            .into_value(),
                    );
                }
            }
            Some("idle") => {
                let outcome = match data["outcome"].as_str() {
                    Some("succeeded") => Some("finished"),
                    Some("interrupted") => Some("interrupted"),
                    Some("failed") => Some("failed"),
                    _ => None,
                };

                self.finish(outcome, &data["error"], at, facts);
            }
            Some(kind) if KNOWN_ROWS.contains(&kind) => (),
            _ => self
                .unread
                .notice(&[&row["type"]], row["version"].as_str(), at, facts),
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn user(&mut self, row: &Value, at: Option<Utc>, emitted: &Emitted, facts: &mut Vec<Value>) {
        if self.working {
            if let Some(key) = identifier(&row["id"]) {
                facts.push(
                    Fact::new("message", key, at)
                        .with("turn", self.turn_id())
                        .with("outcome", "delivered")
                        .into_value(),
                );
            }
            return;
        }

        self.turn = Some(Turn {
            id: turn_id(&row["data"]),
            event: emitted.user,
            at,
        });
        self.working = true;
    }

    fn finish(
        &mut self,
        outcome: Option<&str>,
        error: &Value,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        if std::mem::take(&mut self.working)
            && let Some(turn) = &self.turn
        {
            let error = error["message"]
                .as_str()
                .filter(|_| outcome == Some("failed"));

            facts.push(
                turn.fact()
                    .time("until", at)
                    .with("outcome", outcome)
                    .with("error", error.map(shortened))
                    .into_value(),
            );
        }
    }

    fn assistant(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let data = &row["data"];
        let answered = answered_at(data);
        let variant = &data["model"]["variant"];
        let stop = identifier(&data["finish"]);

        self.working = true;
        update(&mut self.settings.current.version, &row["version"]);
        update(&mut self.settings.current.mode, &data["agent"]);
        self.settings.current.effort = variant
            .as_str()
            .filter(|variant| *variant != "default")
            .map(shortened);
        self.settings.record(created(data), facts);

        if let Some(key) = identifier(&row["id"])
            && let Some(stop) = stop.filter(|stop| !matches!(*stop, "stop" | "tool-calls"))
        {
            facts.push(
                Fact::new("response", key, answered)
                    .with("event", emitted.any.then_some(emitted.first))
                    .with("turn", self.turn_id())
                    .with("stop", stop)
                    .into_value(),
            );
        }

        let events: BTreeMap<&str, u64> = emitted
            .calls
            .iter()
            .map(|call| (call.id.as_str(), call.event))
            .collect();

        for tool in tools(data) {
            self.tool(tool, answered, &events, facts);
        }

        let outcome = match stop {
            Some("tool-calls") => return,
            None => None,
            Some("error") if data["error"]["type"] == "aborted" => Some("interrupted"),
            Some("error") => Some("failed"),
            Some(_) => Some("finished"),
        };
        let completed = instant(&data["time"]["completed"]);

        self.finish(outcome, &data["error"], completed, facts);
    }

    fn tool(
        &self,
        tool: &Value,
        answered: Option<Utc>,
        events: &BTreeMap<&str, u64>,
        facts: &mut Vec<Value>,
    ) {
        let state = &tool["state"];
        let metadata = &state["metadata"];

        if let (Some(id), Some(outcome)) = (tool_call(tool), outcome(state)) {
            facts.push(
                Fact::new("tool", &id, started_at(tool).or(answered))
                    .with("event", events.get(id.as_str()))
                    .time("until", instant(&tool["time"]["completed"]))
                    .with("turn", self.turn_id())
                    .outcome(outcome)
                    .exit_code(metadata["exit"].as_i64())
                    .flag("background", metadata["status"] == "running")
                    .flag("shortened", metadata["truncated"] == true)
                    .with("files", changed_files(metadata))
                    .into_value(),
            );
        }
    }
}
