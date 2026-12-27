mod skills;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::super::content::{clean, identifier, tokens};
use super::{
    Call, Emitted, EmittedCall, Fact, Files, Outcome, SettingsInUse, Turn, Unread, changed_lines,
    cut, line_count, replaced_lines, shortened, update,
};
use crate::sha256_hex;
use crate::time::Utc;

const KNOWN_ROWS: [&str; 26] = [
    "agent-name",
    "ai-title",
    "api-request",
    "api-request-blob",
    "api-request-route",
    "api-request-shape",
    "atis-latch",
    "attachment",
    "call-started",
    "cost-state",
    "custom-title",
    "data-flow-incomplete",
    "data-flow-records",
    "derived-from",
    "file-history-snapshot",
    "fork-context-ref",
    "frame-link",
    "last-prompt",
    "mode",
    "permission-mode",
    "pr-link",
    "progress",
    "queue-operation",
    "session-owner",
    "summary",
    "tools-used",
];

const KNOWN_SYSTEM_ROWS: [&str; 9] = [
    "api_error",
    "away_summary",
    "compact_boundary",
    "informational",
    "local_command",
    "microcompact_boundary",
    "model_refusal_fallback",
    "stop_hook_summary",
    "turn_duration",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Waiting {
    at: Option<Utc>,
    content: Option<String>,
    interjected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Boundary {
    key: String,
    at: Option<Utc>,
    trigger: Option<String>,
    before: Option<u64>,
    after: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(in super::super) struct Reader {
    settings: SettingsInUse,
    unread: Unread,
    turn: Option<Turn>,
    working: bool,
    response: Option<String>,
    calls: BTreeMap<String, Call>,
    background: BTreeMap<String, Vec<Value>>,
    waiting: VecDeque<Waiting>,
    boundary: Option<Boundary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    slash: Option<skills::Command>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    skill_calls: BTreeSet<String>,
}

fn blocks(message: &Value) -> &[Value] {
    message["content"].as_array().map_or(&[], Vec::as_slice)
}

fn texts(content: &Value) -> impl Iterator<Item = &str> {
    let listed = content.as_array().map_or(&[][..], Vec::as_slice);

    content
        .as_str()
        .into_iter()
        .chain(listed.iter().filter_map(|block| block["text"].as_str()))
}

fn tagged<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(&format!("<{tag}>"))?;

    rest.split_once(&format!("</{tag}>"))
        .map(|(inner, _)| inner)
}

fn exit_code(text: &str) -> Option<i64> {
    static EXIT_CODE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)exit code (-?\d{1,10})").unwrap());

    EXIT_CODE.captures(text)?[1].parse().ok()
}

fn failure(text: &str) -> (Outcome, Option<i64>) {
    let opening = cut(text, 400);
    let code = opening
        .starts_with("Exit code")
        .then(|| exit_code(opening))
        .flatten();

    if opening.starts_with("[Request interrupted by user") {
        (Outcome::Cancelled, code)
    } else if opening.starts_with("The user doesn't want to proceed with this tool use") {
        (Outcome::Denied, code)
    } else if opening.contains("timed out after") {
        (Outcome::TimedOut, code)
    } else {
        (Outcome::Failed, code)
    }
}

fn hunk_lines(hunks: &Value) -> (u64, u64) {
    let hunks = hunks.as_array().map_or(&[][..], Vec::as_slice);

    changed_lines(
        hunks
            .iter()
            .filter_map(|hunk| hunk["lines"].as_array())
            .flatten()
            .filter_map(Value::as_str),
    )
}

fn edited_line(result: &Value) -> Option<usize> {
    let [old, new, original] =
        ["oldString", "newString", "originalFile"].map(|name| result[name].as_str());
    let (old, new, original) = (old?, new?, original?);
    let is_shown_whole = |text: &str| {
        let stored = json!(text).to_string();

        clean(&stored).matches("\\n").count() == stored.matches("\\n").count()
    };
    let start = original.find(old)?;

    (!old.is_empty()
        && original.rfind(old) == Some(start)
        && result["replaceAll"] != true
        && result["userModified"] != true
        && is_shown_whole(old)
        && is_shown_whole(new))
    .then(|| original[..start].matches('\n').count() + 1)
}

fn changed_files(result: &Value, outcome: Outcome) -> Option<Vec<Value>> {
    let mut files = Files::default();

    if let Some(path) = result["filePath"].as_str()
        && result["structuredPatch"].is_array()
    {
        let (added, removed) = match (hunk_lines(&result["structuredPatch"]), &result["content"]) {
            ((0, 0), Value::String(created)) if result["type"] == "create" => {
                (line_count(created), 0)
            }
            (counts, _) => counts,
        };

        files.add(path, added, removed);

        if let Some(line) = edited_line(result) {
            files.edited_from(line);
        }
    }
    if outcome == Outcome::Ok
        && result["error"].is_null()
        && let Some(mode @ ("insert" | "delete" | "replace")) = result["edit_mode"].as_str()
        && let Some(path) = result["notebook_path"].as_str()
        && !path.trim().is_empty()
    {
        let old = result["old_source"].as_str();
        let new = result["new_source"].as_str();
        let (added, removed) = match (mode, old, new) {
            ("insert", _, Some(new)) => (line_count(new), 0),
            ("delete", Some(old), _) => (0, line_count(old)),
            ("replace", Some(old), Some(new)) => replaced_lines(old, new),
            _ => (0, 0),
        };

        files.add(path, added, removed);
    }
    for file in result["bashEditDiff"]["files"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if let Some(path) = file["filePath"].as_str() {
            let (added, removed) = hunk_lines(&file["hunks"]);

            files.add(path, added, removed);
        }
    }
    files.into_option()
}

fn permission(decision: &Value) -> Option<&str> {
    let source = identifier(&decision["source"])?;

    if source == "config" {
        identifier(&decision["reasonType"]).or(Some(source))
    } else {
        Some(source)
    }
}

impl Reader {
    pub(super) fn visit(
        &mut self,
        row: &Value,
        main: bool,
        emitted: &Emitted,
        version: u32,
        facts: &mut Vec<Value>,
    ) {
        if main && row["isSidechain"] == true && row["agentId"].is_string() {
            return;
        }

        let at = row["timestamp"].as_str().and_then(Utc::parse);
        let copied = !row["forkedFrom"].is_null();

        if version >= super::READER && !copied {
            skills::record(
                row,
                at,
                emitted,
                self.slash.as_ref(),
                &mut self.skill_calls,
                facts,
            );
        }
        if emitted.any {
            self.slash = if !copied && emitted.user.is_some() {
                skills::command(row)
            } else {
                None
            };
        }
        if !copied {
            let settings = &mut self.settings.current;

            update(&mut settings.version, &row["version"]);
            update(&mut settings.branch, &row["gitBranch"]);
            update(&mut settings.effort, &row["effort"]);
            update(&mut settings.mode, &row["permissionMode"]);
        }

        match row["type"].as_str() {
            Some("user") => self.user(row, at, emitted, facts),
            Some("assistant") => self.assistant(row, at, emitted, facts),
            Some("system") => {
                let subtype = &row["subtype"];

                if subtype == "compact_boundary" {
                    self.boundary = Some(boundary(row, at));
                } else if !subtype
                    .as_str()
                    .is_some_and(|subtype| KNOWN_SYSTEM_ROWS.contains(&subtype))
                {
                    let version = self.settings.current.version.as_deref();

                    self.unread
                        .notice(&[&row["type"], subtype], version, at, facts);
                }
            }
            Some("queue-operation") => self.queue(row, at, facts),
            Some("attachment") => {
                if row["attachment"]["type"] == "queued_command" {
                    for text in texts(&row["attachment"]["prompt"]) {
                        self.finish_background(text, at, facts);
                    }
                }
            }
            Some(kind) if KNOWN_ROWS.contains(&kind) => (),
            _ => {
                let version = self.settings.current.version.as_deref();

                self.unread.notice(&[&row["type"]], version, at, facts);
            }
        }

        if copied {
            facts.retain(|fact| match fact["kind"].as_str() {
                Some("compaction") => true,
                Some("tool") => fact["outcome"] != "ok",
                _ => false,
            });
        }
    }

    fn turn_id(&self) -> Option<&str> {
        self.turn.as_ref().map(|turn| turn.id.as_str())
    }

    fn end_turn(
        &mut self,
        outcome: &str,
        error: Option<String>,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        self.working = false;

        if let Some(turn) = &self.turn {
            facts.push(
                turn.fact()
                    .time("until", at)
                    .with("outcome", outcome)
                    .with("error", error)
                    .into_value(),
            );
        }
    }

    fn user(&mut self, row: &Value, at: Option<Utc>, emitted: &Emitted, facts: &mut Vec<Value>) {
        let message = &row["message"];

        if row["isCompactSummary"] == true {
            let boundary = self.boundary.take().unwrap_or_else(|| boundary(row, at));

            facts.push(
                Fact::new("compaction", &boundary.key, boundary.at)
                    .with("event", emitted.user)
                    .with("trigger", boundary.trigger)
                    .with("before", boundary.before)
                    .with("after", boundary.after)
                    .into_value(),
            );
            return;
        }

        let results: Vec<&Value> = blocks(message)
            .iter()
            .filter(|block| block["type"] == "tool_result")
            .collect();
        let details = if results.len() == 1 {
            &row["toolUseResult"]
        } else {
            &Value::Null
        };

        for result in &results {
            self.tool(result, details, &row["permissionDecision"], at, facts);
        }

        let mut interrupted = false;

        for text in texts(&message["content"]) {
            interrupted |= text.starts_with("[Request interrupted by user");
            self.finish_background(text, at, facts);
        }

        if interrupted {
            self.end_turn("interrupted", None, at, facts);
        } else if results.is_empty()
            && row["isMeta"] != true
            && let Some(event) = emitted.user
            && let Some(id) = identifier(&row["promptId"])
        {
            if self.turn_id() != Some(id) {
                if self.working
                    && let Some(turn) = &self.turn
                {
                    facts.push(turn.fact().into_value());
                }
                self.turn = Some(Turn {
                    id: id.to_owned(),
                    event: Some(event),
                    at,
                });
                self.calls.clear();
                self.skill_calls.clear();
            }
            self.working = true;
        }
    }

    fn tool(
        &mut self,
        result: &Value,
        details: &Value,
        decision: &Value,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        let Some(id) = identifier(&result["tool_use_id"]) else {
            return;
        };
        let call = self.calls.remove(id);
        let (outcome, code) = if decision["decision"] == "reject" {
            (Outcome::Denied, None)
        } else if result["is_error"] == true {
            texts(&result["content"])
                .next()
                .map_or((Outcome::Failed, None), failure)
        } else if details["interrupted"] == true {
            (Outcome::Cancelled, None)
        } else {
            (Outcome::Ok, None)
        };
        let about = |kind: &str, key: &str| {
            Fact::new(kind, key, call.as_ref().and_then(|call| call.at))
                .with("event", call.as_ref().map(|call| call.event))
                .with("turn", self.turn_id())
        };
        let background = details["backgroundTaskId"].is_string();
        let mut unfinished = Vec::new();
        let tool = about("tool", id)
            .time("until", (!background).then_some(at).flatten())
            .with("outcome", (!background).then_some(outcome.name()))
            .exit_code(code)
            .with("hiddenFailure", identifier(&details["hiddenRunFailure"]))
            .with("permission", permission(decision))
            .flag("background", background)
            .flag("shortened", details["persistedOutputPath"].is_string())
            .with("files", changed_files(details, outcome))
            .into_value();

        if background {
            unfinished.push(tool.clone());
        }
        facts.push(tool);

        if let Some(agent) = identifier(&details["agentId"]) {
            let finished = details["status"] == "completed";
            let subagent = about("subagent", agent)
                .with("call", id)
                .with("type", details["agentType"].as_str().map(shortened))
                .with("model", identifier(&details["resolvedModel"]))
                .time("until", finished.then_some(at).flatten())
                .with("outcome", finished.then_some("finished"))
                .into_value();

            if !finished {
                unfinished.push(subagent.clone());
            }
            facts.push(subagent);
        }

        if !unfinished.is_empty() {
            self.background.insert(id.to_owned(), unfinished);
        }
    }

    fn finish_background(&mut self, text: &str, at: Option<Utc>, facts: &mut Vec<Value>) {
        if !text.contains("<task-notification>") {
            return;
        }

        let Some(status) = tagged(text, "status") else {
            return;
        };
        let Some(unfinished) =
            tagged(text, "tool-use-id").and_then(|id| self.background.remove(id))
        else {
            return;
        };

        for mut fact in unfinished {
            let tool = fact["kind"] == "tool";
            let outcome = match status {
                "completed" if tool => Outcome::Ok.name(),
                "completed" => "finished",
                "killed" | "stopped" => Outcome::Cancelled.name(),
                _ => Outcome::Failed.name(),
            };

            fact["outcome"] = json!(outcome);
            if at.is_some() {
                fact["until"] = json!(at);
            }
            if tool && let Some(code) = tagged(text, "summary").and_then(exit_code) {
                fact["exitCode"] = json!(code);
            }
            facts.push(fact);
        }
    }

    fn assistant(
        &mut self,
        row: &Value,
        at: Option<Utc>,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        let message = &row["message"];

        if row["isApiErrorMessage"] == true {
            return self.end_turn("failed", row["error"].as_str().map(shortened), at, facts);
        }
        if message["model"] == "<synthetic>" {
            return;
        }

        for EmittedCall {
            id,
            event,
            is_skill,
            ..
        } in &emitted.calls
        {
            self.calls.insert(id.clone(), Call { event: *event, at });
            if *is_skill && row["forkedFrom"].is_null() {
                self.skill_calls.insert(sha256_hex(id.as_bytes()));
            }
        }

        self.settings.record(at, facts);

        if let Some(id) = identifier(&message["id"])
            && let Some(stop) = identifier(&message["stop_reason"])
            && !matches!(stop, "end_turn" | "tool_use")
            && self.response.as_deref() != Some(id)
        {
            self.response = Some(id.to_owned());
            facts.push(
                Fact::new("response", id, at)
                    .with("event", emitted.first)
                    .with("turn", self.turn_id())
                    .with("stop", stop)
                    .into_value(),
            );
        }

        if message["stop_reason"]
            .as_str()
            .is_some_and(|reason| !matches!(reason, "tool_use" | "pause_turn"))
        {
            self.end_turn("finished", None, at, facts);
        }
    }

    fn queue(&mut self, row: &Value, at: Option<Utc>, facts: &mut Vec<Value>) {
        let text = row["content"].as_str();
        let content = text.map(|text| sha256_hex(text.as_bytes())[..16].to_owned());

        match row["operation"].as_str() {
            Some("enqueue") => self.waiting.push_back(Waiting {
                at,
                content,
                interjected: self.working
                    && text
                        .is_some_and(|text| !text.trim_start().starts_with("<task-notification>")),
            }),
            Some("dequeue") => {
                if let Some(message) = self.waiting.pop_front() {
                    self.deliver(message, "delivered", at, facts);
                }
            }
            Some("remove") => {
                let outcome = if row["reason"] == "absorbed_mid_turn" {
                    "delivered"
                } else {
                    "cancelled"
                };
                let place = self
                    .waiting
                    .iter()
                    .position(|waiting| waiting.content == content);

                if let Some(message) = place.and_then(|place| self.waiting.remove(place)) {
                    self.deliver(message, outcome, at, facts);
                }
            }
            Some("popAll") => {
                for message in std::mem::take(&mut self.waiting) {
                    self.deliver(message, "cancelled", at, facts);
                }
            }
            _ => {
                let version = self.settings.current.version.as_deref();

                self.unread
                    .notice(&[&row["type"], &row["operation"]], version, at, facts);
            }
        }
    }

    fn deliver(&self, message: Waiting, outcome: &str, until: Option<Utc>, facts: &mut Vec<Value>) {
        if let Some(at) = message.at.filter(|_| message.interjected) {
            facts.push(
                Fact::new("message", &at.format_iso(), Some(at))
                    .time("until", until)
                    .with("turn", self.turn_id())
                    .with("outcome", outcome)
                    .into_value(),
            );
        }
    }
}

fn boundary(row: &Value, at: Option<Utc>) -> Boundary {
    let details = &row["compactMetadata"];

    Boundary {
        key: identifier(&row["uuid"]).map_or_else(
            || at.map(Utc::format_iso).unwrap_or_default(),
            str::to_owned,
        ),
        at,
        trigger: match details["trigger"].as_str() {
            Some("auto") => Some("automatic".to_owned()),
            Some("manual") => Some("requested".to_owned()),
            _ => None,
        },
        before: tokens(details, "preTokens"),
        after: tokens(details, "postTokens"),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn line_after(change: Value) -> Option<Value> {
        let mut result = json!({
            "filePath": "/orchard/labels.txt",
            "oldString": "  lime",
            "newString": "  lemon\n  mango",
            "originalFile": "fruit:\n\n  lime\n  plum\n",
            "structuredPatch": [],
        });

        result
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());

        changed_files(&result, Outcome::Ok).unwrap()[0]
            .get("line")
            .cloned()
    }

    #[test]
    fn an_edit_is_placed_at_the_line_its_text_began() {
        assert_eq!(line_after(json!({})), Some(json!(3)));
        assert_eq!(line_after(json!({"oldString": "fruit:"})), Some(json!(1)));
        assert_eq!(line_after(json!({"oldString": "ime\n"})), Some(json!(3)));
    }

    #[test]
    fn an_edit_whose_lines_are_uncertain_has_no_line() {
        let key = "-----BEGIN PRIVATE KEY-----\nAbCd\n-----END PRIVATE KEY-----";
        let quoted_markers =
            "START = \"-----BEGIN PRIVATE KEY-----\"\nEND = \"-----END PRIVATE KEY-----\"";

        for change in [
            json!({"originalFile": null}),
            json!({"oldString": ""}),
            json!({"oldString": "pear"}),
            json!({"oldString": "  "}),
            json!({"replaceAll": true}),
            json!({"userModified": true}),
            json!({"newString": key}),
            json!({"newString": quoted_markers}),
        ] {
            assert_eq!(line_after(change.clone()), None, "{change}");
        }
    }
}
