use std::collections::{HashMap, VecDeque};

use rusqlite::Connection;
use serde_json::{Value, json};

use super::super::content::identifier;
use super::super::grok::{Run, Session, open_index};
use super::{Emitted, Fact, Files, Outcome, Settings, shortened};
use crate::sha256_hex;
use crate::time::Utc;

struct Anchored {
    call: String,
    event: u64,
}

struct Started {
    at: Option<Utc>,
    anchored: Option<Anchored>,
    finished: bool,
}

pub(in super::super) struct Reader<'a> {
    session: &'a Session,
    calls: HashMap<String, VecDeque<Anchored>>,
}

fn call_id(id: &str) -> String {
    identifier(&Value::from(id)).map_or_else(
        || format!("grok:{}", sha256_hex(id.as_bytes())),
        str::to_owned,
    )
}

fn first<'a>(arguments: &'a Value, names: &[&str]) -> &'a Value {
    names
        .iter()
        .map(|name| &arguments[*name])
        .find(|value| !value.is_null())
        .unwrap_or(&Value::Null)
}

fn anchor(name: &Value, arguments: &Value) -> Option<String> {
    let has = |name: &str| !arguments[name].is_null();
    let anchor = if has("command") {
        json!(["shell", arguments["command"]])
    } else if has("globPattern") || has("glob_pattern") {
        json!([
            "glob",
            first(arguments, &["globPattern", "glob_pattern"]),
            first(arguments, &["targetDirectory", "target_directory"])
        ])
    } else if has("pattern") {
        json!([
            "grep",
            arguments["pattern"],
            arguments["path"],
            arguments["glob"]
        ])
    } else if has("path") {
        let tool = match name.as_str()?.to_ascii_lowercase().as_str() {
            "read" => "read",
            "edit" | "strreplace" => "edit",
            _ => return None,
        };

        json!([tool, arguments["path"]])
    } else {
        return None;
    };

    Some(anchor.to_string())
}

fn outcome(result: &Value) -> Outcome {
    let error = &result["error"];

    if error.is_null() && result["status"] == "success" {
        return if result["value"]["exitCode"].as_i64().unwrap_or(0) == 0 {
            Outcome::Ok
        } else {
            Outcome::Failed
        };
    }

    let message = error["message"]
        .as_str()
        .or(result["status"].as_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mentions = |words: &[&str]| words.iter().any(|word| message.contains(word));

    if mentions(&["timed out", "timeout"]) {
        Outcome::TimedOut
    } else if mentions(&["cancelled", "canceled", "interrupted", "aborted"]) {
        Outcome::Cancelled
    } else if mentions(&["denied", "rejected", "not allowed"]) {
        Outcome::Denied
    } else {
        Outcome::Failed
    }
}

fn changed_files(arguments: &Value, value: &Value) -> Option<Vec<Value>> {
    let mut files = Files::default();
    let lines = |name: &str| value[name].as_u64();

    if let Some(path) = arguments["path"].as_str()
        && (lines("linesAdded").is_some() || lines("linesRemoved").is_some())
    {
        files.add(
            path,
            lines("linesAdded").unwrap_or(0),
            lines("linesRemoved").unwrap_or(0),
        );
    }
    files.into_option()
}

fn target(arguments: &Value) -> Option<String> {
    first(
        arguments,
        &[
            "command",
            "globPattern",
            "glob_pattern",
            "pattern",
            "path",
            "query",
        ],
    )
    .as_str()
    .map(shortened)
}

impl<'a> Reader<'a> {
    pub(in super::super) fn new(session: &'a Session) -> Self {
        Self {
            session,
            calls: HashMap::new(),
        }
    }

    pub(in super::super) fn visit(&mut self, row: &Value, emitted: &Emitted) {
        let blocks = row["message"]["content"].as_array();
        let inputs = blocks.into_iter().flatten().filter(|block| {
            block["type"] == "tool_use"
                && identifier(&block["name"]).is_some()
                && block["input"].is_object()
        });

        for (block, call) in inputs.zip(&emitted.calls) {
            if let Some(anchor) = anchor(&block["name"], &block["input"]) {
                self.calls.entry(anchor).or_default().push_back(Anchored {
                    call: call.id.clone(),
                    event: call.event,
                });
            }
        }
    }

    pub(in super::super) fn finish(mut self, facts: &mut Vec<Value>) -> rusqlite::Result<()> {
        let session = self.session;
        let indexes = session
            .indexes
            .iter()
            .map(|path| open_index(path))
            .collect::<Result<Vec<_>, _>>()?;
        let mut settings = Settings::default();

        for run in &session.runs {
            let at = run.started.or(run.finished);

            if run.effort.is_some()
                && settings.effort != run.effort
                && let Some(at) = at
            {
                settings.effort.clone_from(&run.effort);
                facts.push(settings.fact(at).into_value());
            }
            if let Some(id) = &run.id {
                let mut calls = HashMap::new();

                for index in &indexes {
                    self.tools(index, id, &mut calls, facts)?;
                }
                facts.push(turn(run, id).into_value());
            }
        }
        Ok(())
    }

    fn tools(
        &mut self,
        index: &Connection,
        run: &str,
        calls: &mut HashMap<String, Started>,
        facts: &mut Vec<Value>,
    ) -> rusqlite::Result<()> {
        let recorded = index
            .prepare("select 1 from sqlite_schema where type='table' and name='run_events'")?
            .exists([])?;

        if !recorded {
            return Ok(());
        }

        let mut query = index.prepare(
            "select payload_json,created_at from run_events where run_id=? order by seq",
        )?;
        let mut rows = query.query([run])?;

        while let Some(row) = rows.next()? {
            let Some(text) = row.get_ref(0)?.as_str().ok() else {
                continue;
            };

            if !text.contains("\"tool_call\"") {
                continue;
            }

            let payload: Value = serde_json::from_str(text).unwrap_or_default();
            let message = &payload["message"];
            let at = row.get_ref(1)?.as_str().ok().and_then(Utc::parse);

            if message["type"] != "tool_call" {
                continue;
            }
            let Some(id) = message["call_id"].as_str().map(call_id) else {
                continue;
            };
            let (arguments, result) = (&message["args"], &message["result"]);
            let has_result = result.is_object();
            let call = calls.entry(id.clone()).or_insert_with(|| Started {
                at: at.filter(|_| !has_result),
                anchored: anchor(&message["name"], arguments)
                    .and_then(|anchor| self.calls.get_mut(&anchor))
                    .and_then(VecDeque::pop_front),
                finished: false,
            });

            if !has_result || std::mem::replace(&mut call.finished, true) {
                continue;
            }

            let value = &result["value"];
            let anchored = call.anchored.as_ref();
            let unmatched = anchored.is_none();
            let key = anchored.map_or(&id, |anchored| &anchored.call);
            let fact = Fact::new("tool", key, call.at)
                .with("event", anchored.map(|anchored| anchored.event))
                .time("until", at)
                .with("turn", run)
                .outcome(outcome(result))
                .exit_code(value["exitCode"].as_i64())
                .flag(
                    "shortened",
                    value["clientTruncated"] == true || value["ripgrepTruncated"] == true,
                )
                .with("files", changed_files(arguments, value))
                .with("name", identifier(&message["name"]).filter(|_| unmatched))
                .with("target", unmatched.then(|| target(arguments)).flatten());

            facts.push(fact.into_value());
        }
        Ok(())
    }
}

fn turn(run: &Run, id: &str) -> Fact {
    let outcome = match run.status.as_deref() {
        Some("FINISHED") => Some("finished"),
        Some("ERROR" | "EXPIRED") => Some("failed"),
        Some("CANCELLED") => Some("interrupted"),
        _ => None,
    };

    Fact::new("turn", id, run.started)
        .time("until", run.finished)
        .with("request", run.request.as_deref())
        .with("outcome", outcome)
        .with("error", run.error.as_deref())
}
