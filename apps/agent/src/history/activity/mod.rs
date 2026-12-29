pub(super) mod antigravity;
pub(super) mod claude;
pub(super) mod codex;
pub(super) mod deepseek;
#[cfg(test)]
mod examples;
pub(super) mod grok;
pub(super) mod kimi;
pub(super) mod opencode;
pub(super) mod pi;
pub(super) mod upload;
pub(super) mod zcode;

use std::collections::BTreeSet;
use std::ops::RangeInclusive;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::content::{clean, identifier};
use crate::protocol::{ActivityPosition, HistoryTool};
use crate::sha256_hex;
use crate::time::Utc;

const READER: u32 = 4;
const BASE_READER: u32 = 3;

const TARGET_CHARACTERS: usize = 200;
const CALL_CHARACTERS: usize = 8_000;
const NAME_CHARACTERS: usize = 50;
const PATH_CHARACTERS: usize = 512;
const MAXIMUM_FILES: usize = 50;
const RECORDED_TIMES: RangeInclusive<i64> = 0..=253_402_300_799_999;
const CHAIN_LENGTH: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Outcome {
    Ok,
    Failed,
    Denied,
    Cancelled,
    TimedOut,
}

impl Outcome {
    fn name(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Failed => "failed",
            Self::Denied => "denied",
            Self::Cancelled => "cancelled",
            Self::TimedOut => "timed-out",
        }
    }
}

pub(super) struct Fact(Map<String, Value>);

impl Fact {
    fn new(kind: &str, key: &str, at: Option<Utc>) -> Self {
        Self(Map::from_iter([
            ("kind".to_owned(), json!(kind)),
            ("key".to_owned(), json!(key)),
        ]))
        .time("at", at)
    }

    fn time(self, name: &str, at: Option<Utc>) -> Self {
        self.with(name, at.filter(|at| RECORDED_TIMES.contains(&at.millis())))
    }

    fn exit_code(self, code: Option<i64>) -> Self {
        self.with("exitCode", code.and_then(|code| i32::try_from(code).ok()))
    }

    fn with(mut self, name: &str, value: impl Serialize) -> Self {
        let value = json!(value);

        if !value.is_null() {
            self.0.insert(name.to_owned(), value);
        }
        self
    }

    fn flag(self, name: &str, present: bool) -> Self {
        self.with(name, present.then_some(true))
    }

    fn outcome(self, outcome: Outcome) -> Self {
        self.with("outcome", outcome.name())
    }

    fn into_value(self) -> Value {
        Value::Object(self.0)
    }
}

struct EmittedCall {
    id: String,
    event: u64,
    text: String,
    is_skill: bool,
}

#[derive(Default)]
pub(super) struct Emitted {
    first: u64,
    any: bool,
    started: bool,
    calls: Vec<EmittedCall>,
    results: Vec<(String, Value)>,
    user: Option<u64>,
}

impl Emitted {
    pub(super) fn begin(&mut self, ordinal: u64) {
        self.first = ordinal;
        self.any = false;
        self.started |= ordinal > 0;
        self.calls.clear();
        self.results.clear();
        self.user = None;
    }

    pub(super) fn record(&mut self, ordinal: u64, event: &Value) {
        self.any = true;
        self.started = true;
        match event["kind"].as_str() {
            Some("call") => {
                if let Some(call) = event["call"].as_str() {
                    let text = event["body"].as_str().unwrap_or_default();

                    self.calls.push(EmittedCall {
                        id: call.to_owned(),
                        event: ordinal,
                        text: cut(text, CALL_CHARACTERS).to_owned(),
                        is_skill: event["name"] == "Skill",
                    });
                }
            }
            Some("result") => {
                if let Some(call) = event["call"].as_str() {
                    self.results.push((call.to_owned(), event["at"].clone()));
                }
            }
            Some("user" | "compaction") => {
                self.user.get_or_insert(ordinal);
            }
            _ => (),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Call {
    event: u64,
    at: Option<Utc>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Turn {
    id: String,
    event: Option<u64>,
    at: Option<Utc>,
}

impl Turn {
    fn fact(&self) -> Fact {
        Fact::new("turn", &self.id, self.at).with("event", self.event)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Settings {
    version: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
    branch: Option<String>,
    context: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct SettingsInUse {
    current: Settings,
    recorded: Settings,
}

impl SettingsInUse {
    fn record(&mut self, at: Option<Utc>, facts: &mut Vec<Value>) {
        if let Some(at) = at
            && self.current != self.recorded
        {
            self.recorded.clone_from(&self.current);
            facts.push(self.current.fact(at).into_value());
        }
    }
}

impl Settings {
    fn fact(&self, at: Utc) -> Fact {
        Fact::new("settings", &at.format_iso(), Some(at))
            .with("version", &self.version)
            .with("effort", &self.effort)
            .with("mode", &self.mode)
            .with("branch", &self.branch)
            .with("context", self.context)
    }
}

fn update(setting: &mut Option<String>, value: &Value) {
    if let Some(text) = value.as_str().filter(|text| !text.is_empty())
        && setting.as_deref() != Some(text)
    {
        *setting = Some(shortened(text));
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Unread {
    version: Option<String>,
    rows: BTreeSet<String>,
}

impl Unread {
    fn notice(
        &mut self,
        kinds: &[&Value],
        version: Option<&str>,
        at: Option<Utc>,
        facts: &mut Vec<Value>,
    ) {
        if self.version.as_deref() != version {
            self.version = version.map(str::to_owned);
            self.rows.clear();
        }

        let names: Vec<&str> = kinds.iter().map_while(|kind| identifier(kind)).collect();
        let row = if names.is_empty() {
            "unnamed".to_owned()
        } else {
            cut(&names.join("/"), NAME_CHARACTERS).to_owned()
        };

        if self.rows.insert(row.clone()) {
            let key = format!("{row}:{}", version.unwrap_or_default());
            let key = key.replace(
                |c: char| !(c.is_ascii_alphanumeric() || "-_.:/".contains(c)),
                "-",
            );

            facts.push(
                Fact::new("unread", &key, at)
                    .with("row", row)
                    .with("version", version)
                    .into_value(),
            );
        }
    }
}

pub(super) fn shortened(text: &str) -> String {
    cut(&clean(text), TARGET_CHARACTERS).to_owned()
}

fn cut(text: &str, characters: usize) -> &str {
    text.char_indices()
        .nth(characters)
        .map_or(text, |(end, _)| &text[..end])
}

pub(super) fn unless_implied(mut fact: Value, emitted: &Emitted) -> Option<Value> {
    if fact["kind"] != "tool" || fact["outcome"] != "ok" {
        return Some(fact);
    }

    let fields = fact.as_object_mut()?;

    if fields.get("exitCode") == Some(&json!(0)) {
        fields.remove("exitCode");
    }

    let has_result = emitted.results.iter().any(|(call, at)| {
        fields["key"] == call.as_str() && fields.get("until").is_none_or(|until| until == at)
    });
    let implied = has_result
        && fields.iter().all(|(name, value)| match name.as_str() {
            "kind" | "key" | "at" | "until" | "event" | "turn" | "outcome" => true,
            "permission" => value == "mode",
            _ => false,
        });

    (!implied).then_some(fact)
}

#[derive(Default)]
struct Files(Vec<Value>);

impl Files {
    fn add(&mut self, path: &str, added: u64, removed: u64) {
        if self.0.len() < MAXIMUM_FILES {
            let path = clean(path);

            self.0
                .push(json!({"path":cut(&path, PATH_CHARACTERS),"added":added,"removed":removed}));
        }
    }

    fn edited_from(&mut self, line: usize) {
        if let Some(file) = self.0.last_mut() {
            file["line"] = line.into();
        }
    }

    fn into_option(self) -> Option<Vec<Value>> {
        (!self.0.is_empty()).then_some(self.0)
    }
}

fn line_count(text: &str) -> u64 {
    text.lines().count() as u64
}

fn changed_lines<'a>(lines: impl Iterator<Item = &'a str>) -> (u64, u64) {
    lines.fold((0, 0), |(added, removed), line| {
        match line.as_bytes().first() {
            Some(b'+') => (added + 1, removed),
            Some(b'-') => (added, removed + 1),
            _ => (added, removed),
        }
    })
}

fn replaced_lines(old: &str, new: &str) -> (u64, u64) {
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let before = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let after = old[before..]
        .iter()
        .rev()
        .zip(new[before..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let changed = |lines: &[&str]| (lines.len() - before - after) as u64;

    (changed(&new), changed(&old))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Reader {
    Codex(codex::Reader),
    ClaudeCode(claude::Reader),
    Deepseek(deepseek::Reader),
    GrokBuild,
    Pi(pi::Reader),
    Opencode(opencode::Reader),
    Zcode(zcode::Reader),
    KimiCode(kimi::Reader),
    Antigravity(antigravity::Reader),
}

pub fn version(tool: HistoryTool, events: Option<u32>) -> u32 {
    if matches!(
        tool,
        HistoryTool::Pi | HistoryTool::KimiCode | HistoryTool::Antigravity
    ) || (tool == HistoryTool::ClaudeCode && events >= Some(3))
    {
        READER
    } else {
        BASE_READER
    }
}

pub fn beginning(reader: u32) -> ActivityPosition {
    ActivityPosition {
        reader,
        events: 0,
        rows: 0,
        chain: String::new(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub position: ActivityPosition,
    reader: Reader,
}

impl Progress {
    pub(super) fn start(tool: HistoryTool, events: Option<u32>) -> Self {
        Self {
            position: beginning(version(tool, events)),
            reader: match tool {
                HistoryTool::Codex => Reader::Codex(Default::default()),
                HistoryTool::ClaudeCode => Reader::ClaudeCode(Default::default()),
                HistoryTool::Deepseek => Reader::Deepseek(Default::default()),
                HistoryTool::GrokBuild => Reader::GrokBuild,
                HistoryTool::Pi => Reader::Pi(Default::default()),
                HistoryTool::Zcode => Reader::Zcode(Default::default()),
                HistoryTool::Opencode => Reader::Opencode(Default::default()),
                HistoryTool::KimiCode => Reader::KimiCode(Default::default()),
                HistoryTool::Antigravity => Reader::Antigravity(Default::default()),
            },
        }
    }

    pub(super) fn visit(
        &mut self,
        row: &Value,
        main: bool,
        emitted: &Emitted,
        facts: &mut Vec<Value>,
    ) {
        match &mut self.reader {
            Reader::Codex(reader) => reader.visit(row, emitted, facts),
            Reader::ClaudeCode(reader) => {
                reader.visit(row, main, emitted, self.position.reader, facts)
            }
            Reader::Deepseek(reader) => reader.visit(row, emitted, facts),
            Reader::Pi(reader) => reader.visit(row, emitted, facts),
            Reader::Zcode(reader) => reader.visit(row, emitted, facts),
            Reader::Opencode(reader) => reader.visit(row, emitted, facts),
            Reader::KimiCode(reader) => reader.visit(row, emitted, facts),
            Reader::Antigravity(reader) => reader.visit(row, emitted, facts),
            Reader::GrokBuild => (),
        }
    }

    pub(super) fn advance(&mut self, fact: &Value) {
        let mut chained = std::mem::take(&mut self.position.chain);

        chained.push_str(&fact.to_string());
        self.position.chain = sha256_hex(chained.as_bytes());
        self.position.chain.truncate(CHAIN_LENGTH);
        self.position.rows += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::{replaced_lines, shortened};

    #[test]
    fn counts_the_lines_between_what_two_versions_share() {
        assert_eq!(replaced_lines("a\nb\nc\n", "a\nx\ny\nc\n"), (2, 1));
        assert_eq!(replaced_lines("a\na\n", "a\na\na\n"), (1, 0));
        assert_eq!(replaced_lines("same\n", "same\n"), (0, 0));
    }

    #[test]
    fn removes_a_credential_that_shortening_would_cut_in_half() {
        let command = format!("{} --password {}", "x".repeat(185), "s".repeat(60));

        assert!(!shortened(&command).contains("sss"));
    }
}
