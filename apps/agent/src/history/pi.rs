use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{call_id, clean, content, identifier, tokens};
use super::origin;
use super::sources::hashed_key;
use super::transcript::{open, read_line};
use crate::config::is_uuid;
use crate::protocol::{HistoryOrigin, Recording};
use crate::time::Utc;

const VERSION: u64 = 3;
const DIRECT_PROVIDERS: [&str; 5] = ["anthropic", "fireworks", "openai", "openai-codex", "xai"];

fn project_folder(name: Option<&str>) -> Option<&str> {
    name.filter(|name| name.len() >= 4 && name.starts_with("--") && name.ends_with("--"))
}

fn file_name(path: &Path) -> Option<&str> {
    path.file_name()?.to_str()
}

fn is_made_by_pi(id: &str) -> bool {
    is_uuid(id) && id.as_bytes()[14] == b'7' && !id.bytes().any(|byte| byte.is_ascii_uppercase())
}

fn session_key(file: &str, id: &str) -> String {
    if is_made_by_pi(id) {
        id.to_owned()
    } else {
        hashed_key(&format!("fleetfrog:pi:{file}"))
    }
}

fn file_stem(path: &Path) -> Option<&str> {
    file_name(path)?.strip_suffix(".jsonl")
}

fn key_of(path: &Path) -> Option<String> {
    let file = file_stem(path)?;
    let (_, id) = file.split_once('_')?;

    (!id.is_empty()).then(|| session_key(file, id))
}

pub(super) fn recording(relative: &Path) -> Option<Recording> {
    let folders: Vec<_> = relative.parent()?.iter().collect();
    let expected = match folders.as_slice() {
        [] => true,
        [folder] => project_folder(folder.to_str()).is_some(),
        _ => false,
    };

    key_of(relative)
        .filter(|_| expected)
        .map(|session| Recording {
            session,
            subagent: None,
        })
}

fn sessions_folder(file: &Path) -> Option<&Path> {
    let folder = file.parent()?;

    if project_folder(file_name(folder)).is_some() {
        folder.parent()
    } else {
        Some(folder)
    }
}

fn is_supported(header: &Value) -> bool {
    header["type"] == "session" && header["version"] == VERSION
}

fn has_supported_header(path: &Path) -> bool {
    path.to_str()
        .and_then(|path| read_line(&mut open(path, 0).ok()?, &mut Vec::new()).ok()?)
        .and_then(|line| line.row)
        .is_some_and(|header| is_supported(&header))
}

fn is_collected_with(original: &str, copy: &Path) -> bool {
    Path::new(original).canonicalize().is_ok_and(|original| {
        key_of(&original).is_some()
            && sessions_folder(&original) == sessions_folder(copy)
            && has_supported_header(&original)
    })
}

pub(super) fn recorded_at(row: &Value) -> Option<Utc> {
    row["timestamp"].as_str().and_then(Utc::parse)
}

fn is_copied(entry: &Value, into: &Value) -> bool {
    recorded_at(entry)
        .zip(recorded_at(into))
        .is_some_and(|(entry, header)| entry < header)
}

pub(super) fn origin(header: &Value, first_entry: &Value) -> HistoryOrigin {
    HistoryOrigin {
        folder: origin::folder(&header["cwd"]),
        repository: None,
        parent: None,
        forked_from: header["parentSession"]
            .as_str()
            .filter(|_| is_copied(first_entry, header))
            .and_then(|original| key_of(Path::new(original))),
    }
}

pub(super) fn entry_key(entry: &Value) -> Option<String> {
    let id = identifier(&entry["id"])?;
    let at = identifier(&entry["timestamp"])?;

    Some(format!("{id}:{at}"))
}

pub(super) fn tool_call(value: &Value) -> Option<String> {
    call_id(value, "pi")
}

fn model(source: &Value) -> Option<String> {
    let provider = identifier(&source["provider"])?;
    let model = identifier(&source["responseModel"]).or_else(|| identifier(&source["model"]))?;

    if DIRECT_PROVIDERS.contains(&provider) {
        Some(model.to_owned())
    } else {
        identifier(&json!(format!("{provider}/{model}"))).map(str::to_owned)
    }
}

fn usage(entry: &Value, counts: &Value) -> Value {
    json!({
        "kind":"usage","request":null,"last":null,"total":null,
        "response":{
            "message":entry_key(entry).map(|key| format!("pi:{key}")),
            "uncached":tokens(counts,"input"),
            "cached":tokens(counts,"cacheRead"),
            "cacheWrite":tokens(counts,"cacheWrite"),
            "cacheWriteHour":tokens(counts,"cacheWrite1h"),
            "output":tokens(counts,"output"),
            "reasoning":tokens(counts,"reasoning")
        }
    })
}

fn background_usage(entry: &Value, counts: &Value) -> Value {
    let mut event = usage(entry, counts);

    event["background"] = json!(true);
    event
}

fn said(kind: &str, value: &Value) -> Value {
    match (content(value), value.as_array()) {
        (Some(body), _) => json!({"kind":kind,"body":body}),
        (None, Some(blocks)) if !blocks.is_empty() => json!({"kind":kind,"body":"[omitted]"}),
        _ => json!({"kind":"gap"}),
    }
}

fn shell_command(message: &Value) -> Value {
    let command = message["command"].as_str().unwrap_or_default();
    let output = message["output"].as_str().unwrap_or_default();

    json!({"kind":"developer","body":clean(&format!("$ {command}\n{output}"))})
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
enum Stage {
    #[default]
    Header,
    Waiting {
        folder: String,
    },
    Started,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    stage: Stage,
    counted_in_original_until: Option<Utc>,
}

impl Transcript {
    fn read_header(&mut self, row: &Value, session: &str, path: &Path) -> io::Result<()> {
        let file = file_stem(path).unwrap_or_default();
        let belongs = row["id"]
            .as_str()
            .is_some_and(|id| session_key(file, id) == session);

        if !is_supported(row) || !belongs {
            return Err(io::ErrorKind::InvalidData.into());
        }

        self.stage = Stage::Waiting {
            folder: clean(row["cwd"].as_str().unwrap_or_default()),
        };
        self.counted_in_original_until = row["parentSession"]
            .as_str()
            .filter(|original| is_collected_with(original, path))
            .and_then(|_| recorded_at(row));
        Ok(())
    }

    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        session: &str,
        path: &str,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let row = row.unwrap_or(&Value::Null);

        if self.stage == Stage::Header {
            return self.read_header(row, session, Path::new(path));
        }

        let at = recorded_at(row);

        self.counted_in_original_until = self
            .counted_in_original_until
            .filter(|copied| at.is_some_and(|at| at < *copied));

        let counted_in_original = self.counted_in_original_until.is_some();
        let mut send = |mut event: Value, model: Option<&str>| {
            if event["kind"] == "usage" && counted_in_original {
                return Ok(());
            }
            if let Stage::Waiting { folder } = &self.stage {
                emit(json!({"kind":"session","body":folder,"at":at,"model":null,"turn":null}))?;
                self.stage = Stage::Started;
            }
            event["at"] = json!(at);
            event["model"] = json!(model);
            event["turn"] = Value::Null;
            emit(event)
        };
        let message = &row["message"];

        match (row["type"].as_str(), message["role"].as_str()) {
            (Some("message"), Some("user")) => send(said("user", &message["content"]), None)?,
            (Some("message"), Some("assistant")) => {
                let model = model(message);
                let model = model.as_deref();
                let blocks = message["content"].as_array().map_or(&[][..], Vec::as_slice);

                for block in blocks
                    .iter()
                    .filter(|block| block["type"] == "text" && block["text"] != "")
                {
                    send(said("assistant", &block["text"]), model)?;
                }
                send(usage(row, &message["usage"]), model)?;
                for block in blocks.iter().filter(|block| block["type"] == "toolCall") {
                    send(
                        match (tool_call(&block["id"]), identifier(&block["name"])) {
                            (Some(call), Some(name)) => json!({
                                "kind":"call","call":call,"name":name,
                                "body":clean(&block["arguments"].to_string())
                            }),
                            _ => json!({"kind":"gap"}),
                        },
                        model,
                    )?;
                }
            }
            (Some("message"), Some("toolResult")) => send(
                tool_call(&message["toolCallId"]).map_or_else(
                    || json!({"kind":"gap"}),
                    |call| {
                        let body = content(&message["content"]).unwrap_or("[omitted]".into());

                        json!({"kind":"result","call":call,"body":body})
                    },
                ),
                None,
            )?,
            (Some("message"), Some("bashExecution")) if message["excludeFromContext"] != true => {
                send(shell_command(message), None)?;
            }
            (Some("compaction"), _) => send(said("compaction", &row["summary"]), None)?,
            (Some("branch_summary"), _) => send(said("developer", &row["summary"]), None)?,
            (Some("custom_message"), _) => send(said("developer", &row["content"]), None)?,
            (Some("usage"), _) => {
                send(background_usage(row, &row["usage"]), model(row).as_deref())?;
            }
            (None, _) => send(json!({"kind":"gap"}), None)?,
            _ => (),
        }

        let unnamed = match row["type"].as_str() {
            Some("message") if message["role"] == "toolResult" => &message["usage"],
            Some("compaction" | "branch_summary") => &row["usage"],
            _ => &Value::Null,
        };

        if unnamed.is_object() {
            send(background_usage(row, unnamed), None)?;
        }
        Ok(())
    }
}
