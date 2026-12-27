use std::collections::BTreeMap;

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::content::{identifier, tokens};
use super::{
    Emitted, EmittedCall, Fact, Files, Outcome, SettingsInUse, Turn, Unread, changed_lines,
    line_count, shortened, update,
};
use crate::time::Utc;

const KNOWN_EVENTS: [&str; 30] = [
    "agent_message",
    "agent_reasoning",
    "agent_reasoning_raw_content",
    "agent_reasoning_section_break",
    "background_event",
    "context_compacted",
    "deprecation_notice",
    "entered_review_mode",
    "error",
    "exec_command_begin",
    "exec_command_end",
    "exited_review_mode",
    "item_started",
    "mcp_tool_call_begin",
    "mcp_tool_call_end",
    "model_reroute",
    "patch_apply_begin",
    "patch_apply_end",
    "plan_update",
    "stream_error",
    "thread_goal_updated",
    "thread_name_updated",
    "thread_rolled_back",
    "token_count",
    "turn_diff",
    "user_message",
    "view_image_tool_call",
    "warning",
    "web_search_begin",
    "web_search_end",
];

const KNOWN_RESPONSES: [&str; 14] = [
    "additional_tools",
    "agent_message",
    "compaction",
    "configuration_update",
    "custom_tool_call",
    "function_call",
    "ghost_snapshot",
    "image_generation_call",
    "local_shell_call",
    "message",
    "reasoning",
    "tool_search_call",
    "tool_search_output",
    "web_search_call",
];

const KNOWN_ITEMS: [&str; 7] = [
    "AgentMessage",
    "CollabAgentToolCall",
    "ContextCompaction",
    "EnteredReviewMode",
    "ExitedReviewMode",
    "Plan",
    "Reasoning",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    event: u64,
    at: Option<Utc>,
    text: String,
    ended: Option<Ended>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    files: Option<Vec<Value>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Ended {
    outcome: Outcome,
    code: Option<i64>,
}

impl Call {
    fn finish(&mut self, work: Ended) {
        if self.ended.is_none_or(|ended| ended.outcome == Outcome::Ok) {
            self.ended = Some(work);
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    turn: Option<Turn>,
    messages: u32,
    calls: BTreeMap<String, Call>,
    subagents: BTreeMap<String, Value>,
}

fn millis(value: &Value) -> Option<Utc> {
    value.as_i64().map(Utc::from_millis)
}

fn seconds(value: &Value) -> Option<Utc> {
    value.as_i64()?.checked_mul(1000).map(Utc::from_millis)
}

fn variant(value: &Value) -> Option<&str> {
    value
        .as_str()
        .or_else(|| value["type"].as_str())
        .or_else(|| Some(value.as_object()?.keys().next()?.as_str()))
}

fn command_text(command: &Value) -> Option<String> {
    let words: Vec<&str> = command
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();

    match words.as_slice() {
        [_, flag, script] if flag.starts_with('-') => Some(shortened(script)),
        words => Some(shortened(&words.join(" "))),
    }
}

fn changed_files(changes: &Value) -> Option<Vec<Value>> {
    let mut files = Files::default();

    let changes = changes.as_object()?;
    for (path, change) in changes {
        let content = || change["content"].as_str().map_or(0, line_count);
        let (added, removed) = match change["type"].as_str() {
            Some("add") => (content(), 0),
            Some("delete") => (0, content()),
            _ => changed_lines(
                change["unified_diff"]
                    .as_str()
                    .unwrap_or_default()
                    .lines()
                    .skip_while(|line| !line.starts_with("@@")),
            ),
        };

        files.add(path, added, removed);
    }
    for change in changes.values() {
        if change["type"] == "update"
            && let Some(path) = change["move_path"].as_str()
            && !path.trim().is_empty()
            && !changes.contains_key(path)
        {
            files.add(path, 0, 0);
        }
    }
    files.into_option()
}

fn ended(item: &Value) -> Ended {
    let code = item["exit_code"].as_i64();
    let outcome = match item["status"].as_str() {
        Some("declined") => Outcome::Denied,
        Some("failed") => Outcome::Failed,
        _ if item["result"]["isError"] == true || code.unwrap_or(0) != 0 => Outcome::Failed,
        _ => Outcome::Ok,
    };

    Ended {
        outcome,
        code: code.filter(|_| outcome != Outcome::Denied),
    }
}

fn opening(output: &Value) -> &str {
    output
        .as_str()
        .or_else(|| {
            output
                .as_array()?
                .iter()
                .find_map(|block| block["text"].as_str())
        })
        .unwrap_or_default()
}

#[derive(Deserialize)]
struct CommandEnd {
    exit_code: i64,
    #[serde(rename = "chunk_id")]
    _chunk: IgnoredAny,
    #[serde(rename = "wall_time_seconds")]
    _wall_time: IgnoredAny,
}

fn failed_command(output: &Value) -> Option<i64> {
    output
        .as_array()?
        .iter()
        .filter_map(|block| block["text"].as_str())
        .filter(|text| text.starts_with('{'))
        .filter_map(|text| serde_json::from_str::<CommandEnd>(text).ok())
        .map(|command| command.exit_code)
        .find(|code| *code != 0)
}

enum Script {
    Ended(Outcome),
    Running,
}

fn script(output: &str) -> Option<Script> {
    let (state, rest) = output.split_once('\n')?;

    if !rest.starts_with("Wall time ") {
        return None;
    }

    match state {
        "Script completed" => Some(Script::Ended(Outcome::Ok)),
        "Script failed" => Some(Script::Ended(Outcome::Failed)),
        "Script terminated" => Some(Script::Ended(Outcome::Cancelled)),
        _ => state
            .starts_with("Script running with cell ID ")
            .then_some(Script::Running),
    }
}

fn web_target(item: &Value) -> Option<String> {
    let action = &item["action"];

    [&action["url"], &item["query"], &action["query"]]
        .into_iter()
        .filter_map(Value::as_str)
        .find(|target| !target.is_empty())
        .map(shortened)
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let payload = &row["payload"];
        let at = row["timestamp"].as_str().and_then(Utc::parse);

        match row["type"].as_str() {
            Some("session_meta") => {
                update(&mut self.settings.current.version, &payload["cli_version"]);
                update(&mut self.settings.current.branch, &payload["git"]["branch"]);
            }
            Some("turn_context") => {
                update(&mut self.settings.current.effort, &payload["effort"]);
                if let (Some(approval), Some(sandbox)) = (
                    variant(&payload["approval_policy"]),
                    variant(&payload["sandbox_policy"]),
                ) {
                    self.settings.current.mode = Some(shortened(&format!("{approval}/{sandbox}")));
                }
            }
            Some("event_msg") => self.event(payload, at, emitted, facts),
            Some("response_item") => self.response_item(payload, at, emitted, facts),
            Some("token_usage_record") => self.settings.record(at, facts),
            Some("compacted") => {
                let key = identifier(&payload["compaction_response_id"])
                    .or_else(|| identifier(&payload["window_id"]))
                    .map(str::to_owned)
                    .or_else(|| at.map(Utc::format_iso));

                if let Some(key) = key {
                    facts.push(
                        Fact::new("compaction", &key, at)
                            .with("event", emitted.first)
                            .with("turn", self.turn_id())
                            .with(
                                "before",
                                tokens(
                                    &payload["latest_token_usage_record"]["usage"],
                                    "total_tokens",
                                ),
                            )
                            .into_value(),
                    );
                }
            }
            Some("world_state" | "inter_agent_communication_metadata" | "retained_context") => (),
            _ => self.unread(&[&row["type"]], at, facts),
        }
    }

    fn unread(&mut self, kinds: &[&Value], at: Option<Utc>, facts: &mut Vec<Value>) {
        self.unread
            .notice(kinds, self.settings.current.version.as_deref(), at, facts);
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn event(
        &mut self,
        payload: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        match payload["type"].as_str() {
            Some("task_started") => {
                if let Some(unfinished) = self.turn.take() {
                    facts.push(unfinished.fact().into_value());
                }
                self.turn = identifier(&payload["turn_id"]).map(|id| Turn {
                    id: id.to_owned(),
                    event: Some(emitted.first),
                    at,
                });
                self.messages = 0;
                self.calls.clear();
                self.settings.current.context =
                    tokens(payload, "model_context_window").or(self.settings.current.context);
            }
            Some(kind @ ("task_complete" | "turn_aborted")) => {
                let Some(id) = identifier(&payload["turn_id"]).or(self.turn_id()) else {
                    return;
                };
                let turn = self
                    .turn
                    .clone()
                    .filter(|turn| turn.id == id)
                    .unwrap_or_else(|| Turn {
                        id: id.to_owned(),
                        event: None,
                        at: seconds(&payload["started_at"]),
                    });
                let error = &payload["error"];
                let (outcome, cause) = if kind == "turn_aborted" {
                    ("interrupted", payload["reason"].as_str())
                } else if error.is_null() {
                    ("finished", None)
                } else {
                    ("failed", variant(&error["codex_error_info"]))
                };

                facts.push(
                    turn.fact()
                        .time("until", at)
                        .with("outcome", outcome)
                        .with("error", cause.map(shortened))
                        .with("firstToken", tokens(payload, "time_to_first_token_ms"))
                        .into_value(),
                );
                if self.turn_id() == Some(turn.id.as_str()) {
                    self.turn = None;
                }
            }
            Some("thread_settings_applied") => {
                update(
                    &mut self.settings.current.effort,
                    &payload["thread_settings"]["reasoning_effort"],
                );
            }
            Some("item_completed") => self.item(payload, at, facts),
            Some(kind) if KNOWN_EVENTS.contains(&kind) => (),
            _ => self.unread(&[&Value::from("event_msg"), &payload["type"]], at, facts),
        }
    }

    fn response_item(
        &mut self,
        payload: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        for EmittedCall {
            id, event, text, ..
        } in &emitted.calls
        {
            self.calls.insert(
                id.clone(),
                Call {
                    event: *event,
                    at,
                    text: text.clone(),
                    ended: None,
                    files: None,
                },
            );
        }

        match payload["type"].as_str() {
            Some("function_call_output" | "custom_tool_call_output") => {
                let Some(id) = identifier(&payload["call_id"]) else {
                    return;
                };
                let call = self.calls.remove(id);
                let work = call.as_ref().and_then(|call| call.ended);
                let ended = match script(opening(&payload["output"])) {
                    Some(script) if work.is_none_or(|work| work.outcome == Outcome::Ok) => {
                        match script {
                            Script::Ended(Outcome::Ok) => {
                                let code = failed_command(&payload["output"]);

                                Some(Ended {
                                    outcome: code.map_or(Outcome::Ok, |_| Outcome::Failed),
                                    code,
                                })
                            }
                            Script::Ended(outcome) => Some(Ended {
                                outcome,
                                code: None,
                            }),
                            Script::Running => None,
                        }
                    }
                    _ => work,
                };

                facts.push(
                    Fact::new("tool", id, call.as_ref().and_then(|call| call.at))
                        .with("event", call.as_ref().map(|call| call.event))
                        .time("until", at)
                        .with("outcome", ended.map(|ended| ended.outcome.name()))
                        .exit_code(ended.and_then(|ended| ended.code))
                        .with("files", call.and_then(|call| call.files))
                        .into_value(),
                );
            }
            Some(kind) if KNOWN_RESPONSES.contains(&kind) => (),
            _ => self.unread(
                &[&Value::from("response_item"), &payload["type"]],
                at,
                facts,
            ),
        }
    }

    fn item(&mut self, payload: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let item = &payload["item"];
        let Some(id) = identifier(&item["id"]) else {
            return;
        };
        let started = millis(&payload["started_at_ms"]).or(at);
        let completed = millis(&payload["completed_at_ms"]).or(at);
        let turn = identifier(&payload["turn_id"]);
        let (name, target) = match item["type"].as_str() {
            Some("CommandExecution") => {
                (Some("command".to_owned()), command_text(&item["command"]))
            }
            Some("McpToolCall") => (
                identifier(&item["server"])
                    .zip(identifier(&item["tool"]))
                    .map(|(server, tool)| format!("{server}.{tool}")),
                None,
            ),
            Some("Extension") => (
                identifier(&item["kind"]).map(str::to_owned),
                item["query"].as_str().map(shortened),
            ),
            Some("WebSearch") => (Some("web.search".to_owned()), web_target(item)),
            Some("FileChange") => (Some("file-change".to_owned()), None),
            Some("ImageView") => (
                Some("image-view".to_owned()),
                item["path"].as_str().map(shortened),
            ),
            Some("SubAgentActivity") => {
                return self.subagent(item, turn, started, completed, facts);
            }
            Some("UserMessage") => {
                self.messages += 1;
                if self.messages > 1 {
                    facts.push(
                        Fact::new("message", id, started)
                            .time("until", completed)
                            .with("turn", turn)
                            .with("outcome", "delivered")
                            .into_value(),
                    );
                }
                return;
            }
            Some(kind) if KNOWN_ITEMS.contains(&kind) => {
                if let Some(call) = self.calls.get_mut(id) {
                    call.finish(ended(item));
                }
                return;
            }
            _ => {
                return self.unread(&[&Value::from("item_completed"), &item["type"]], at, facts);
            }
        };
        let work = ended(item);
        let parent = if self.calls.contains_key(id) {
            Some(id.to_owned())
        } else if self.calls.len() == 1 {
            self.calls
                .iter()
                .find(|(_, call)| started >= call.at)
                .map(|(id, _)| id.clone())
        } else {
            None
        };

        if let Some(call) = parent.as_ref().and_then(|id| self.calls.get_mut(id)) {
            call.finish(work);
            if parent.as_deref() == Some(id) {
                if item["type"] == "FileChange" && work.outcome == Outcome::Ok {
                    call.files = changed_files(&item["changes"]);
                }
                return;
            }
        }

        let shown = |target: &String| {
            parent
                .as_ref()
                .and_then(|id| self.calls.get(id))
                .is_some_and(|call| call.text.contains(target.as_str()))
        };

        facts.push(
            Fact::new("tool", id, started)
                .time("until", completed)
                .with("turn", turn.filter(|_| parent.is_none()))
                .with("name", name)
                .with("target", target.filter(|target| !shown(target)))
                .with("call", &parent)
                .outcome(work.outcome)
                .exit_code(work.code)
                .with("files", changed_files(&item["changes"]))
                .into_value(),
        );
    }

    fn subagent(
        &mut self,
        item: &Value,
        turn: Option<&str>,
        started: Option<Utc>,
        completed: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        let Some(agent) = identifier(&item["agent_thread_id"]) else {
            return;
        };

        match item["kind"].as_str() {
            Some("started") => {
                let call = identifier(&item["id"]);
                let fact = Fact::new("subagent", agent, started)
                    .with(
                        "event",
                        call.and_then(|call| self.calls.get(call))
                            .map(|call| call.event),
                    )
                    .with("turn", turn)
                    .with("call", call)
                    .with("model", identifier(&item["model"]))
                    .with("effort", identifier(&item["reasoning_effort"]))
                    .into_value();

                self.subagents.insert(agent.to_owned(), fact.clone());
                facts.push(fact);
            }
            Some("completed") => {
                let fact = self
                    .subagents
                    .remove(agent)
                    .and_then(|fact| match fact {
                        Value::Object(fields) => Some(Fact(fields)),
                        _ => None,
                    })
                    .unwrap_or_else(|| Fact::new("subagent", agent, None).with("turn", turn));

                facts.push(
                    fact.time("until", completed)
                        .with("outcome", "finished")
                        .into_value(),
                );
            }
            _ => (),
        }

        if let Some(call) = identifier(&item["id"]).and_then(|id| self.calls.get_mut(id)) {
            call.finish(Ended {
                outcome: Outcome::Ok,
                code: None,
            });
        }
    }
}
