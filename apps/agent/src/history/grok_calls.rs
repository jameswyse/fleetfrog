use std::collections::{HashMap, VecDeque};
use std::io;

use rusqlite::Connection;
use serde_json::{Value, json};

use super::content::{clean, identifier};
use super::grok::{Session, records_events};
use super::sqlite;
use crate::sha256_hex;
use crate::time::Utc;

const COMMAND_FOLDERS: &str = "
    select distinct coalesce(payload_json ->> '$.message.args.workingDirectory',
                             payload_json ->> '$.message.args.working_directory')
      from run_events
     where run_id = ?1 and json_valid(payload_json)
       and payload_json ->> '$.message.type' = 'tool_call'";

pub(super) struct RecordedCall {
    pub id: String,
    pub run: String,
    pub name: Value,
    pub arguments: Value,
    pub started: Option<Utc>,
    pub finished: Option<Finished>,
    pub shown_as: Option<String>,
}

pub(super) struct Finished {
    pub at: Option<Utc>,
    pub result: Value,
}

#[derive(Default)]
pub(super) struct RecordedCalls {
    calls: Vec<RecordedCall>,
    unclaimed: HashMap<String, VecDeque<usize>>,
}

fn call_id(id: &str) -> String {
    identifier(&Value::from(id)).map_or_else(
        || format!("grok:{}", sha256_hex(id.as_bytes())),
        str::to_owned,
    )
}

pub(super) fn first<'a>(arguments: &'a Value, names: &[&str]) -> &'a Value {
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

fn body(result: &Value) -> String {
    let value = &result["value"];
    let text = |name: &str| value[name].as_str();

    if let Some(message) = result["error"]["message"].as_str() {
        return clean(message);
    }
    if let (Some(output), Some(errors)) = (text("stdout"), text("stderr")) {
        let code = value["exitCode"].as_i64().unwrap_or(0);
        let failure = (code != 0).then(|| format!("Exit code {code}"));
        let parts = [failure.as_deref(), Some(output), Some(errors)];
        let shown: Vec<&str> = parts
            .into_iter()
            .flatten()
            .filter(|part| !part.is_empty())
            .collect();

        return clean(&shown.join("\n"));
    }
    if let Some(files) = value["files"].as_array() {
        let files: Vec<&str> = files.iter().filter_map(Value::as_str).collect();

        return clean(&files.join("\n"));
    }
    "[omitted]".to_owned()
}

pub(super) fn command_folders(session: &Session) -> io::Result<Vec<String>> {
    let read = || {
        let mut folders = Vec::new();

        for path in &session.indexes {
            let index = sqlite::open(path)?;

            if !records_events(&index)? {
                continue;
            }
            for run in session.runs.iter().filter_map(|run| run.id.as_deref()) {
                folders.extend(sqlite::texts(&index, COMMAND_FOLDERS, run)?);
            }
        }

        Ok(folders)
    };

    read().map_err(sqlite::failure)
}

impl RecordedCalls {
    pub(super) fn read(session: &Session) -> rusqlite::Result<Self> {
        let indexes = session
            .indexes
            .iter()
            .map(|path| sqlite::open(path))
            .collect::<Result<Vec<_>, _>>()?;
        let mut recorded = Self::default();

        for run in session.runs.iter().filter_map(|run| run.id.as_deref()) {
            let mut places = HashMap::new();

            for index in &indexes {
                recorded.read_run(index, run, &mut places)?;
            }
        }
        Ok(recorded)
    }

    fn read_run(
        &mut self,
        index: &Connection,
        run: &str,
        places: &mut HashMap<String, usize>,
    ) -> rusqlite::Result<()> {
        if !records_events(index)? {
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

            let mut payload: Value = serde_json::from_str(text).unwrap_or_default();
            let Some(message) = payload.get_mut("message") else {
                continue;
            };

            if message["type"] != "tool_call" {
                continue;
            }

            let Some(id) = message["call_id"].as_str().map(call_id) else {
                continue;
            };
            let at = row.get_ref(1)?.as_str().ok().and_then(Utc::parse);
            let result = message["result"].take();
            let has_result = result.is_object();
            let place = *places.entry(id.clone()).or_insert_with(|| {
                let (name, arguments) = (message["name"].take(), message["args"].take());

                if let Some(anchor) = anchor(&name, &arguments) {
                    self.unclaimed
                        .entry(anchor)
                        .or_default()
                        .push_back(self.calls.len());
                }
                self.calls.push(RecordedCall {
                    id,
                    run: run.to_owned(),
                    name,
                    arguments,
                    started: at.filter(|_| !has_result),
                    finished: None,
                    shown_as: None,
                });
                self.calls.len() - 1
            });

            if has_result {
                self.calls[place]
                    .finished
                    .get_or_insert(Finished { at, result });
            }
        }
        Ok(())
    }

    pub(super) fn claim(&mut self, call: &str, name: &Value, arguments: &Value) -> Option<String> {
        let place = self
            .unclaimed
            .get_mut(&anchor(name, arguments)?)?
            .pop_front()?;
        let recorded = &mut self.calls[place];

        recorded.shown_as = Some(call.to_owned());
        recorded
            .finished
            .as_ref()
            .map(|finished| body(&finished.result))
    }

    pub(super) fn of_run<'a>(&'a self, run: &'a str) -> impl Iterator<Item = &'a RecordedCall> {
        self.calls.iter().filter(move |call| call.run == run)
    }
}
