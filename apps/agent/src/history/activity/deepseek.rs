use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{identifier, instant, tokens};
use super::super::deepseek::tool_call;
use super::{
    Emitted, EmittedCall, Fact, Files, Outcome, SettingsInUse, Turn, Unread, replaced_lines,
    shortened, update,
};
use crate::time::Utc;

const KNOWN_ROWS: [&str; 14] = [
    "approval/policy",
    "assistant/chunk",
    "developer/message",
    "request/header",
    "sandbox/mode",
    "session",
    "session/end-seed",
    "session/title",
    "step/end",
    "step/start",
    "system/message",
    "tool/call",
    "tool/progress",
    "user/message",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    event: u64,
    at: Option<Utc>,
    permission: Option<String>,
    job: Job,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Job {
    None,
    Running,
    Settled { killed: bool, code: Option<i64> },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Waiting {
    at: Option<Utc>,
    interjected: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    seeded: bool,
    turn: Option<Turn>,
    calls: BTreeMap<String, Call>,
    approvals: BTreeMap<String, String>,
    background: BTreeMap<String, Value>,
    waiting: BTreeMap<String, Vec<Waiting>>,
}

fn exit_code(text: &str) -> Option<i64> {
    let digits: String = text
        .rsplit_once("exit code")?
        .1
        .trim_start_matches([':', ' '])
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '-')
        .collect();

    digits.parse().ok()
}

fn printed_exit_code(content: &Value) -> Option<i64> {
    let text = content
        .as_str()
        .or_else(|| content.as_array()?.last()?["text"].as_str())?
        .trim_end();
    let last = &text[text.rfind('\n').map_or(0, |end| end + 1)..];

    last.strip_prefix("[exit code: ")?
        .strip_suffix(']')?
        .parse()
        .ok()
}

fn error_outcome(code: Option<&str>) -> Outcome {
    let code = code.unwrap_or_default().to_ascii_lowercase();

    if code.contains("denied") || code.contains("reject") {
        Outcome::Denied
    } else if code.contains("cancel") || code.contains("abort") {
        Outcome::Cancelled
    } else if code.contains("timeout") || code.contains("timed") {
        Outcome::TimedOut
    } else {
        Outcome::Failed
    }
}

fn job_outcome(killed: bool, code: Option<i64>) -> Outcome {
    if killed {
        Outcome::Cancelled
    } else if code.is_some_and(|code| code != 0) {
        Outcome::Failed
    } else {
        Outcome::Ok
    }
}

fn changed_files(diffs: &Value) -> Option<Vec<Value>> {
    let mut files = Files::default();

    for diff in diffs.as_array().into_iter().flatten() {
        if let Some(path) = diff["path"].as_str() {
            let (added, removed) = replaced_lines(
                diff["oldText"].as_str().unwrap_or_default(),
                diff["newText"].as_str().unwrap_or_default(),
            );

            files.add(path, added, removed);
        }
    }
    files.into_option()
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let data = &row["data"];
        let at = instant(&row["time"]);

        if let Some(turn) = &mut self.turn {
            turn.event = turn.event.or(emitted.user);
        }
        for EmittedCall { id, event, .. } in &emitted.calls {
            self.calls.insert(
                id.clone(),
                Call {
                    event: *event,
                    at,
                    permission: None,
                    job: Job::None,
                },
            );
        }

        match row["type"].as_str() {
            Some("session") => self.seeded = row["isSeeded"] == true,
            Some("turn/start") => {
                if let Some(unfinished) = self.turn.take() {
                    facts.push(unfinished.fact().into_value());
                }
                self.turn = data["turn"].as_u64().map(|turn| Turn {
                    id: turn.to_string(),
                    event: None,
                    at,
                });
                self.calls.clear();
            }
            Some("turn/end") => self.end_turn(&data["reason"], at, facts),
            Some("assistant/message" | "assistant/attempt") => {
                let response = &data["message"]["source"]["replayState"]["response"];

                self.settings.record(at, facts);

                if let Some(id) = identifier(&response["responseId"]) {
                    facts.push(
                        Fact::new("response", id, at)
                            .with("event", emitted.any.then_some(emitted.first))
                            .with("turn", self.turn_id())
                            .with("stop", identifier(&response["stopReason"]))
                            .into_value(),
                    );
                }
            }
            Some("tool/result") if row["surfaceOp"]["op"] != "replace" => {
                self.tool(data, at, facts);
            }
            Some("tool/result") => (),
            Some("approval/asked") => {
                if let (Some(approval), Some(call)) =
                    (identifier(&data["id"]), tool_call(&data["callId"]))
                {
                    self.approvals.insert(approval.to_owned(), call);
                }
            }
            Some("approval/decided") => {
                let call = identifier(&data["id"]).and_then(|id| self.approvals.remove(id));

                if let Some(call) = call.and_then(|call| self.calls.get_mut(&call)) {
                    call.permission = identifier(&data["outcome"]).map(str::to_owned);
                }
            }
            Some("job/registered") => {
                if let Some(call) =
                    tool_call(&data["toolCall"]["callId"]).and_then(|id| self.calls.get_mut(&id))
                {
                    call.job = Job::Running;
                }
            }
            Some("job/settled") => self.settle(data, at, facts),
            Some("agent/inbox/spliced") => self.inbox(data, at, facts),
            Some("model/selection") => {
                update(&mut self.settings.current.effort, &data["reasoningEffort"]);
            }
            Some("permission/preset") => update(&mut self.settings.current.mode, &data["preset"]),
            Some("request/context") => {
                self.settings.current.context =
                    tokens(data, "contextWindow").or(self.settings.current.context);
            }
            Some(kind) if KNOWN_ROWS.contains(&kind) => (),
            _ => self.unread.notice(&[&row["type"]], None, at, facts),
        }
        if self.seeded && !emitted.started {
            facts.clear();
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn end_turn(&mut self, reason: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let Some(turn) = self.turn.take() else {
            return;
        };
        let kind = reason["kind"].as_str();
        let (outcome, error) = match kind {
            Some("completed") => ("finished", None),
            Some("aborted") => ("interrupted", None),
            _ => ("failed", kind),
        };

        facts.push(
            turn.fact()
                .time("until", at)
                .with("outcome", outcome)
                .with("error", error.map(shortened))
                .into_value(),
        );
    }

    fn tool(&mut self, data: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let message = &data["message"];
        let Some(id) = tool_call(&message["toolCallId"]) else {
            return;
        };
        let call = self.calls.remove(&id);
        let error = identifier(&data["error"]["code"]);
        let job = call.as_ref().map_or(&Job::None, |call| &call.job);
        let running = *job == Job::Running;
        let (outcome, code) = match (message["isError"] == true, job) {
            (true, _) => (
                Some(error_outcome(error)),
                printed_exit_code(&message["content"]),
            ),
            (false, Job::Settled { killed, code }) => (Some(job_outcome(*killed, *code)), *code),
            (false, _) => {
                let failure = printed_exit_code(&message["content"]).filter(|code| *code != 0);

                (failure.is_none().then_some(Outcome::Ok), None)
            }
        };
        let fact = Fact::new("tool", &id, call.as_ref().and_then(|call| call.at))
            .with("event", call.as_ref().map(|call| call.event))
            .time("until", (!running).then_some(at).flatten())
            .with("turn", self.turn_id())
            .with("outcome", outcome.filter(|_| !running).map(Outcome::name))
            .with("error", error)
            .exit_code(code)
            .with(
                "permission",
                call.as_ref().and_then(|call| call.permission.as_deref()),
            )
            .flag("background", running)
            .flag("shortened", data["meta"]["truncated"] == true)
            .with("files", changed_files(&data["meta"]["diffs"]))
            .into_value();

        if running {
            self.background.insert(id, fact.clone());
        }
        facts.push(fact);
    }

    fn settle(&mut self, data: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let Some(id) = tool_call(&data["toolCall"]["callId"]) else {
            return;
        };
        let killed = data["status"] != "completed";
        let code = data["detail"].as_str().and_then(exit_code);

        if let Some(call) = self.calls.get_mut(&id) {
            call.job = Job::Settled { killed, code };
        } else if let Some(mut fact) = self.background.remove(&id) {
            fact["outcome"] = json!(job_outcome(killed, code).name());
            fact["until"] = json!(instant(&data["finishedAt"]).or(at));
            if let Some(code) = code {
                fact["exitCode"] = json!(code);
            }
            facts.push(fact);
        }
    }

    fn inbox(&mut self, data: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let turn = self.turn.as_ref().map(|turn| turn.id.clone());
        let queue = self
            .waiting
            .entry(data["target"].as_str().unwrap_or_default().to_owned())
            .or_default();
        let count = |key: &str| data[key].as_u64().unwrap_or(0) as usize;
        let start = count("start").min(queue.len());
        let end = start.saturating_add(count("removedCount")).min(queue.len());
        let inserted = data["inserted"].as_array().map_or(&[][..], Vec::as_slice);
        let arrivals = inserted.iter().map(|message| Waiting {
            at,
            interjected: turn.is_some() && message["source"]["kind"] == "user",
        });

        for message in queue.splice(start..end, arrivals.collect::<Vec<_>>()) {
            if let Some(sent) = message.at.filter(|_| message.interjected) {
                facts.push(
                    Fact::new("message", &sent.format_iso(), Some(sent))
                        .time("until", at)
                        .with("turn", turn.as_deref())
                        .with("outcome", "delivered")
                        .into_value(),
                );
            }
        }
    }
}
