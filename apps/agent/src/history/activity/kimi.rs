use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{identifier, instant, tokens};
use super::super::kimi::model;
use super::{
    Emitted, Fact, Files, Outcome, SettingsInUse, Turn, Unread, line_count, replaced_lines,
    shortened, update,
};
use crate::sha256_hex;
use crate::time::Utc;

const KNOWN_ROWS: [&str; 51] = [
    "agent.switched",
    "auto_review.ancestry_recorded",
    "auto_review.decision",
    "changeNotifier.snapshot",
    "context.clear",
    "context.undo",
    "context.undone",
    "cron.add",
    "cron.cursor",
    "cron.delete",
    "environment.set_binding",
    "file_history.checkpoint",
    "file_history.tracked",
    "forked",
    "full_compaction.cancel",
    "full_compaction.complete",
    "goal.clear",
    "goal.create",
    "goal.update",
    "interaction.request",
    "interaction.resolved",
    "interruptionReminder.recorded",
    "interruptionReminder.requested",
    "llm.request",
    "llm.tools_snapshot",
    "mcp.server_failed",
    "mcp.server_failure_resolved",
    "mcp.tools_discovered",
    "metadata",
    "plan.revision",
    "plan_mode.cancel",
    "plan_mode.enter",
    "plan_mode.exit",
    "plugin.session_start",
    "prompt.completed",
    "subagent.started",
    "swarm_mode.enter",
    "swarm_mode.exit",
    "tool_select.initialized",
    "tool_select.tools_changed",
    "tools.register_user_tool",
    "tools.reset_active_tools",
    "tools.set_active_tools",
    "tools.settled",
    "tools.unregister_user_tool",
    "tools.update_store",
    "tower_mode.enter",
    "tower_mode.exit",
    "turn.cancel",
    "turn.steer",
    "usage.record",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    id: String,
    event: u64,
    at: Option<Utc>,
    files: Option<Vec<Value>>,
    background_task: Option<String>,
    ended_early: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Waiting {
    at: Option<Utc>,
    turn: Option<String>,
}

impl Waiting {
    fn fact(self, id: &str, until: Option<Utc>, outcome: &str) -> Fact {
        Fact::new("message", id, self.at)
            .time("until", until)
            .with("turn", self.turn)
            .with("outcome", outcome)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    turn: Option<Turn>,
    reply: Option<u64>,
    calls: BTreeMap<String, Call>,
    decisions: BTreeMap<String, String>,
    background: BTreeMap<String, Value>,
    subagents: BTreeMap<String, Value>,
    waiting: BTreeMap<String, Waiting>,
    compaction_source: Option<String>,
}

fn last_line(output: &Value) -> &str {
    output
        .as_str()
        .or_else(|| output.as_array()?.last()?["text"].as_str())
        .and_then(|text| text.trim_end().lines().last())
        .unwrap_or_default()
}

fn failure(decision: Option<&str>, output: &Value) -> (Outcome, Option<i64>) {
    let status = last_line(output);
    let code = status
        .strip_prefix("Command failed with exit code: ")
        .and_then(|code| code.trim_end_matches('.').parse().ok());
    let outcome = if decision == Some("rejected") || status.contains(" denied by ") {
        Outcome::Denied
    } else if decision == Some("cancelled")
        || status == "Interrupted by user"
        || status.starts_with("Tool execution was interrupted ")
    {
        Outcome::Cancelled
    } else if status.starts_with("Command killed by timeout ")
        || status.contains(" timed out after ")
    {
        Outcome::TimedOut
    } else {
        Outcome::Failed
    };

    (outcome, code)
}

fn changed_files(display: &Value) -> Option<Vec<Value>> {
    let text = |name: &str| display[name].as_str().unwrap_or_default();
    let (added, removed) = match display["operation"].as_str()? {
        "edit" => replaced_lines(text("before"), text("after")),
        "write" => (line_count(text("content")), 0),
        _ => return None,
    };
    let mut files = Files::default();

    files.add(display["path"].as_str()?, added, removed);
    files.into_option()
}

fn replacements(output: &Value) -> u64 {
    last_line(output)
        .strip_prefix("Replaced ")
        .and_then(|rest| rest.split(' ').next()?.parse().ok())
        .unwrap_or(1)
}

fn repeated(mut files: Vec<Value>, times: u64) -> Vec<Value> {
    for file in &mut files {
        for count in ["added", "removed"] {
            let once = file[count].as_u64().unwrap_or_default();

            file[count] = json!(once.saturating_mul(times));
        }
    }
    files
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let at = instant(&row["time"]);

        match row["type"].as_str() {
            Some("profile.bind" | "config.update") => {
                let settings = &mut self.settings.current;

                update(&mut settings.effort, &row["thinkingLevel"]);
                update(&mut settings.effort, &row["thinkingEffort"]);
            }
            Some("permission.set_mode") => {
                update(&mut self.settings.current.mode, &row["mode"]);
            }
            Some("permission.record_approval_result") => {
                if let (Some(call), Some(decision)) = (
                    row["toolCallId"].as_str(),
                    identifier(&row["result"]["decision"]),
                ) {
                    self.decisions.insert(call.to_owned(), decision.to_owned());
                }
            }
            Some("turn.prompt") => {
                if let Some(unfinished) = self.turn.take() {
                    facts.push(unfinished.fact().into_value());
                }
                self.turn = row["turnId"].as_u64().map(|turn| Turn {
                    id: turn.to_string(),
                    event: None,
                    at,
                });
                self.calls.clear();
                self.decisions.clear();
            }
            Some("turn.ended") => self.end_turn(row, at, facts),
            Some("prompt.steered") => {
                if let Some(message) = identifier(&row["messageId"]) {
                    let turn = self.turn.as_ref().map(|turn| turn.id.clone());

                    self.waiting
                        .insert(message.to_owned(), Waiting { at, turn });
                }
            }
            Some("prompt.aborted") => {
                if let Some(id) = identifier(&row["promptId"])
                    && let Some(sent) = self.waiting.remove(id)
                {
                    facts.push(sent.fact(id, at, "cancelled").into_value());
                }
            }
            Some("context.append_message") => {
                self.message(&row["message"], at, emitted, facts);
            }
            Some("context.append_loop_event") => self.loop_event(row, at, emitted, facts),
            Some("full_compaction.begin") => {
                self.compaction_source = identifier(&row["source"]).map(str::to_owned);
            }
            Some("context.apply_compaction") => {
                let trigger = match self.compaction_source.take().as_deref() {
                    Some("auto") => Some("automatic"),
                    Some("manual") => Some("requested"),
                    _ => None,
                };

                if let Some(at) = at {
                    facts.push(
                        Fact::new("compaction", &at.format_iso(), Some(at))
                            .with("event", emitted.user)
                            .with("turn", self.turn_id())
                            .with("trigger", trigger)
                            .with("before", tokens(row, "tokensBefore"))
                            .with("after", tokens(row, "tokensAfter"))
                            .into_value(),
                    );
                }
            }
            Some("subagent.spawned") => self.spawn(row, at, facts),
            Some("subagent.completed") => self.finish_subagent(row, "finished", at, facts),
            Some("subagent.failed") => self.finish_subagent(row, "failed", at, facts),
            Some("subagent.cancelled") => self.finish_subagent(row, "cancelled", at, facts),
            Some("task.started") => {
                if let Some(call) = row["info"]["parentToolCallId"]
                    .as_str()
                    .and_then(|id| self.calls.get_mut(id))
                {
                    call.background_task = row["info"]["taskId"].as_str().map(str::to_owned);
                }
            }
            Some("task.terminated") => self.finish_task(&row["info"], at, facts),
            Some(kind) if KNOWN_ROWS.contains(&kind) => (),
            _ => self.unread.notice(&[&row["type"]], None, at, facts),
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn end_turn(&mut self, row: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let Some(turn) = self.turn.take() else {
            return;
        };
        let outcome = match row["reason"].as_str() {
            Some("completed") => Some("finished"),
            Some("cancelled") => Some("interrupted"),
            Some("failed") => Some("failed"),
            _ => None,
        };
        let error = row["error"]["message"]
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

    fn message(
        &mut self,
        message: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        if let Some(turn) = &mut self.turn {
            turn.event = turn.event.or(emitted.user);
        }
        for call in &emitted.calls {
            self.start_call(&call.id, call.id.clone(), call.event, at, None);
        }
        if message["role"] == "tool" {
            self.finish_call(message, message, &message["content"], at, facts);
        }

        if let Some(id) = identifier(&message["id"])
            && let Some(sent) = self.waiting.remove(id)
        {
            facts.push(sent.fact(id, at, "delivered").into_value());
        }
    }

    fn loop_event(
        &mut self,
        row: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        let event = &row["event"];

        match event["type"].as_str() {
            Some("step.begin") => {
                self.reply = None;
                self.settings.record(at, facts);
            }
            Some("content.part") => {
                self.reply = self.reply.or(emitted.any.then_some(emitted.first));
            }
            Some("tool.call") => {
                if let (Some(native), Some(call)) =
                    (event["toolCallId"].as_str(), emitted.calls.first())
                {
                    let files = changed_files(&event["display"]);

                    self.reply = self.reply.or(Some(call.event));
                    self.start_call(native, call.id.clone(), call.event, at, files);
                }
            }
            Some("tool.result") => {
                let result = &event["result"];

                self.finish_call(event, result, &result["output"], at, facts);
            }
            Some("step.end") => {
                let stop = identifier(&event["finishReason"])
                    .filter(|stop| !matches!(*stop, "end_turn" | "tool_use"));

                if let (Some(step), Some(stop)) = (identifier(&event["uuid"]), stop) {
                    facts.push(
                        Fact::new("response", step, at)
                            .with("event", self.reply)
                            .with("turn", self.turn_id())
                            .with("stop", stop)
                            .into_value(),
                    );
                }
            }
            _ => self
                .unread
                .notice(&[&row["type"], &event["type"]], None, at, facts),
        }
    }

    fn start_call(
        &mut self,
        native: &str,
        id: String,
        event: u64,
        at: Option<Utc>,
        files: Option<Vec<Value>>,
    ) {
        self.calls.insert(
            native.to_owned(),
            Call {
                id,
                event,
                at,
                files,
                background_task: None,
                ended_early: None,
            },
        );
    }

    fn finish_call(
        &mut self,
        row: &Value,
        result: &Value,
        output: &Value,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        let Some(native) = row["toolCallId"].as_str() else {
            return;
        };
        let Some(call) = self.calls.remove(native) else {
            return;
        };
        let decision = self.decisions.remove(native);
        let running = call.background_task.is_some();
        let (outcome, code) = if result["isError"] == true {
            failure(decision.as_deref(), output)
        } else {
            (Outcome::Ok, None)
        };
        let fact = Fact::new("tool", &call.id, call.at)
            .with("event", call.event)
            .time("until", (!running).then_some(at).flatten())
            .with("turn", self.turn_id())
            .with("outcome", (!running).then_some(outcome.name()))
            .exit_code(code)
            .with("permission", decision)
            .flag("background", running)
            .with(
                "files",
                call.files
                    .filter(|_| outcome == Outcome::Ok)
                    .map(|files| repeated(files, replacements(output))),
            )
            .into_value();

        if let Some(task) = call.background_task {
            self.background.insert(task, fact.clone());
        }
        facts.push(fact);
        if let Some(task) = call.ended_early {
            self.finish_task(&task, at, facts);
        }
    }

    fn finish_task(&mut self, task: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let Some(id) = task["taskId"].as_str() else {
            return;
        };
        let Some(mut fact) = self.background.remove(id) else {
            let running = self
                .calls
                .values_mut()
                .find(|call| call.background_task.as_deref() == Some(id));

            if let Some(call) = running {
                if task["detached"] == false {
                    call.background_task = None;
                } else {
                    call.ended_early = Some(json!({
                        "taskId":id,"status":task["status"],"exitCode":task["exitCode"],
                        "endedAt":task["endedAt"]
                    }));
                }
            }
            return;
        };
        let code = task["exitCode"].as_i64().filter(|code| *code != 0);
        let outcome = match task["status"].as_str() {
            Some("completed") if code.is_none() => Outcome::Ok,
            Some("completed" | "failed") => Outcome::Failed,
            Some("timed_out") => Outcome::TimedOut,
            Some("killed") => Outcome::Cancelled,
            _ => return,
        };

        if let Some(ended) = instant(&task["endedAt"]).or(at) {
            fact["until"] = json!(ended);
        }
        fact["outcome"] = json!(outcome.name());
        if let Some(code) = code.and_then(|code| i32::try_from(code).ok()) {
            fact["exitCode"] = json!(code);
        }
        facts.push(fact);
    }

    fn spawn(&mut self, row: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let Some(id) = identifier(&row["subagentId"]) else {
            return;
        };
        let call = row["parentToolCallId"]
            .as_str()
            .and_then(|id| self.calls.get(id));
        let run = identifier(&row["taskId"])
            .map(str::to_owned)
            .unwrap_or_else(|| {
                let spawn = json!([id, row["parentToolCallUuid"], row["parentToolCallId"], at]);
                sha256_hex(spawn.to_string().as_bytes())
            });
        let fact = Fact::new("subagent", &run, at)
            .with("event", call.map(|call| call.event))
            .with("turn", self.turn_id())
            .with("call", call.map(|call| &call.id))
            .with("type", row["subagentName"].as_str().map(shortened))
            .with("model", model(&row["model"]))
            .with("effort", identifier(&row["thinkingEffort"]))
            .into_value();

        self.subagents.insert(id.to_owned(), fact.clone());
        facts.push(fact);
    }

    fn finish_subagent(
        &mut self,
        row: &Value,
        outcome: &str,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        if let Some(id) = row["subagentId"].as_str()
            && let Some(mut fact) = self.subagents.remove(id)
        {
            if let Some(at) = at {
                fact["until"] = json!(at);
            }
            fact["outcome"] = json!(outcome);
            facts.push(fact);
        }
    }
}
