use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::antigravity::{
    CHECKPOINT, ERROR, REPLY, USER_INPUT, digest, is_result, prompt, recorded_at, step_of,
};
use super::super::antigravity_results::{Made, Results};
use super::{Emitted, Fact, Files, Outcome, Turn, Unread, changed_lines, line_count, shortened};
use crate::config::is_uuid;
use crate::time::Utc;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    event: u64,
    at: Option<Utc>,
    file: Option<ChangedFile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ChangedFile {
    path: String,
    written: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Ended {
    at: Option<Utc>,
    outcome: Option<Outcome>,
    code: Option<i64>,
    diff: Option<(u64, u64)>,
    subagents: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    unread: Unread,
    turn: Option<Turn>,
    working: bool,
    calls: BTreeMap<String, Call>,
    results: Results<Ended>,
}

fn failure_code(row: &Value) -> Option<i64> {
    let status = row["content"]
        .as_str()
        .filter(|_| row["type"] == "RUN_COMMAND")?
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("The command "))?;

    status
        .strip_prefix("The command failed with exit code: ")?
        .trim_end_matches('.')
        .parse()
        .ok()
}

fn diff(content: &str) -> Option<(u64, u64)> {
    let mut blocks = content.split("[diff_block_start]").skip(1).peekable();

    blocks.peek()?;
    Some(blocks.fold((0, 0), |(added, removed), block| {
        let block = block.split("[diff_block_end]").next().unwrap_or_default();
        let (more, fewer) = changed_lines(block.lines());

        (added + more, removed + fewer)
    }))
}

fn call_place(id: &str) -> Option<usize> {
    id.split(':').nth(2)?.parse().ok()
}

fn started_conversations(content: &str) -> Vec<String> {
    static CONVERSATION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#""conversationId"\s*:\s*"([0-9A-Fa-f-]{36})""#).unwrap());
    let found: BTreeSet<String> = CONVERSATION
        .captures_iter(content)
        .map(|found| found[1].to_ascii_lowercase())
        .filter(|id| is_uuid(id))
        .collect();

    found.into_iter().collect()
}

impl Ended {
    fn read(row: &Value) -> Self {
        let content = row["content"].as_str().unwrap_or_default();
        let code = row["exit_code"].as_i64().or_else(|| failure_code(row));
        let outcome = match row["status"].as_str() {
            Some("RUNNING") => None,
            Some("CANCELED" | "INTERRUPTED") => Some(Outcome::Cancelled),
            Some("ERROR" | "INVALID") => Some(Outcome::Failed),
            _ if code.is_some_and(|code| code != 0) => Some(Outcome::Failed),
            _ => Some(Outcome::Ok),
        };

        Self {
            at: recorded_at(row),
            outcome,
            code,
            diff: diff(content),
            subagents: if row["type"] == "INVOKE_SUBAGENT" {
                started_conversations(content)
            } else {
                Vec::new()
            },
        }
    }
}

impl Reader {
    pub(super) fn visit(&mut self, row: &Value, emitted: &Emitted, facts: &mut Vec<Value>) {
        let at = recorded_at(row);
        let Some((step, kind)) = step_of(row) else {
            self.unread.notice(&[&row["type"]], None, at, facts);
            return;
        };

        match kind {
            USER_INPUT => {
                let settled = self.results.settle_before(step);

                self.finish_calls(settled, facts);
                if self.working
                    && let Some(unfinished) = &self.turn
                {
                    facts.push(unfinished.fact().into_value());
                }

                let asked = prompt(row["content"].as_str().unwrap_or_default());

                self.turn = Some(Turn {
                    id: format!("{step}:{}", digest(asked)),
                    event: emitted.user,
                    at,
                });
                self.working = true;
                self.calls.clear();
            }
            REPLY => self.reply(row, step, at, emitted, facts),
            CHECKPOINT => facts.push(
                Fact::new("compaction", &step.to_string(), at)
                    .with("event", emitted.user)
                    .with("turn", self.turn_id())
                    .into_value(),
            ),
            ERROR => self.end_turn("failed", at, row["error"].as_str(), facts),
            _ if is_result(row) => {
                let ended = self.results.receive(step, kind, Ended::read(row));

                self.finish_calls(ended, facts);
            }
            _ => (),
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn end_turn(
        &mut self,
        outcome: &str,
        at: Option<Utc>,
        error: Option<&str>,
        facts: &mut Vec<Value>,
    ) {
        self.working = false;
        if let Some(turn) = &self.turn {
            facts.push(
                turn.fact()
                    .time("until", at)
                    .with("outcome", outcome)
                    .with("error", error.map(shortened))
                    .into_value(),
            );
        }
    }

    fn reply(
        &mut self,
        row: &Value,
        step: u64,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        let requested = row["tool_calls"].as_array().map_or(&[][..], Vec::as_slice);
        let settled = self.results.settle_before(step);
        let mut made = Vec::new();

        self.finish_calls(settled, facts);
        for call in &emitted.calls {
            let Some(place) = call_place(&call.id) else {
                continue;
            };
            let request = &requested[place];
            let arguments = &request["args"];
            let is_edit = arguments["TargetFile"].is_string()
                || matches!(request["name"].as_str(), Some("write_file" | "edit_file"));
            let either =
                |older: &str, newer: &str| arguments[older].as_str().or(arguments[newer].as_str());
            let written = either("CodeContent", "Content").map_or(0, line_count);
            let file = either("TargetFile", "Path")
                .filter(|_| is_edit)
                .map(|path| ChangedFile {
                    path: path.to_owned(),
                    written,
                });

            made.push(Made {
                id: call.id.clone(),
                name: request["name"].as_str().unwrap_or_default().to_owned(),
                place: place as u64,
            });
            self.calls.insert(
                call.id.clone(),
                Call {
                    event: call.event,
                    at,
                    file,
                },
            );
        }

        let settled = self.results.reply(step, requested.len(), made);

        self.finish_calls(settled, facts);

        match row["status"].as_str() {
            Some("ERROR") => self.end_turn("failed", at, row["error"].as_str(), facts),
            Some("CANCELED" | "INTERRUPTED") => self.end_turn("interrupted", at, None, facts),
            _ if requested.is_empty() => self.end_turn("finished", at, None, facts),
            _ => self.working = true,
        }
    }

    fn finish_calls(
        &mut self,
        ended: impl IntoIterator<Item = (Option<String>, Ended)>,
        facts: &mut Vec<Value>,
    ) {
        for (call, ended) in ended {
            if let Some(call) = call {
                self.finish_call(&call, ended, facts);
            }
        }
    }

    fn finish_call(&mut self, id: &str, ended: Ended, facts: &mut Vec<Value>) {
        let Some(call) = self.calls.remove(id) else {
            return;
        };
        let mut files = Files::default();

        if let Some(file) = call.file.filter(|_| ended.outcome == Some(Outcome::Ok)) {
            let (added, removed) = ended.diff.unwrap_or((file.written, 0));

            files.add(&file.path, added, removed);
        }

        for subagent in &ended.subagents {
            facts.push(
                Fact::new("subagent", subagent, ended.at)
                    .with("event", call.event)
                    .with("turn", self.turn_id())
                    .with("call", id)
                    .into_value(),
            );
        }
        facts.push(
            Fact::new("tool", id, call.at)
                .with("event", call.event)
                .time("until", ended.outcome.and(ended.at))
                .with("turn", self.turn_id())
                .with("outcome", ended.outcome.map(Outcome::name))
                .exit_code(ended.code)
                .flag("background", ended.outcome.is_none())
                .with("files", files.into_option())
                .into_value(),
        );
    }
}
