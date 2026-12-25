use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, identifier};
use super::origin;
use super::protobuf::Message;
use super::sources::{SessionFile, Source, session_file};
use super::sqlite;
use crate::config::is_uuid;
use crate::protocol::{HistoryOrigin, HistoryTool, Recording};
use crate::sha256_hex;
use crate::time::Utc;

const LOG: &str = ".system_generated/logs/transcript_full.jsonl";
const LOG_DEPTH: usize = 4;
const FORK: u64 = 2;
const DIGEST_LENGTH: usize = 12;

pub(super) const USER_INPUT: &str = "USER_INPUT";
pub(super) const REPLY: &str = "PLANNER_RESPONSE";
pub(super) const CHECKPOINT: &str = "CHECKPOINT";
pub(super) const ERROR: &str = "ERROR_MESSAGE";
const SYSTEM_MESSAGE: &str = "SYSTEM_MESSAGE";
const HISTORY: &str = "CONVERSATION_HISTORY";

pub(super) fn list(root: &Path) -> Vec<SessionFile> {
    root.read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| {
            let session = entry.file_name().into_string().ok()?;
            let recording = Recording {
                session: is_uuid(&session).then(|| session.to_ascii_lowercase())?,
                subagent: None,
            };

            session_file(
                entry.path().join(LOG),
                HistoryTool::Antigravity,
                recording,
                Source::Log,
            )
        })
        .collect()
}

fn database(log: &str) -> Option<PathBuf> {
    let session = Path::new(log).ancestors().nth(LOG_DEPTH - 1)?;
    let home = session.parent()?.parent()?;
    let name = format!("{}.db", session.file_name()?.to_str()?);

    Some(home.join("conversations").join(name))
}

fn read_database<T: Default>(
    log: &str,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> io::Result<T> {
    let Some(path) = database(log).filter(|path| path.is_file()) else {
        return Ok(T::default());
    };

    match sqlite::open(&path).and_then(|db| read(&db)) {
        Ok(contents) => Ok(contents),
        Err(error)
            if matches!(
                error.sqlite_error_code(),
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
            ) =>
        {
            Err(io::ErrorKind::ResourceBusy.into())
        }
        Err(_) => Ok(T::default()),
    }
}

fn blobs(db: &Connection, query: &str) -> rusqlite::Result<Vec<Vec<u8>>> {
    db.prepare(query)?
        .query_map([], |row| row.get(0))?
        .collect()
}

fn folder(uri: &str) -> Option<String> {
    let path = url::Url::parse(uri).ok()?.to_file_path().ok()?;

    origin::folder(&json!(path.to_str()?))
}

fn metadata_folder(metadata: &Message) -> Option<String> {
    let workspaces = metadata.messages(1);

    workspaces
        .iter()
        .find_map(|workspace| workspace.text(1).and_then(folder))
}

fn session_id(id: &str) -> Option<String> {
    is_uuid(id).then(|| id.to_ascii_lowercase())
}

fn stored_metadata(db: &Connection) -> rusqlite::Result<Vec<u8>> {
    let stored = blobs(
        db,
        "select data from trajectory_metadata_blob where id='main'",
    )?;

    Ok(stored.into_iter().next().unwrap_or_default())
}

pub(super) fn origin(file: &SessionFile) -> io::Result<HistoryOrigin> {
    read_database(&file.path, |db| {
        let metadata = stored_metadata(db)?;
        let metadata = Message::parse(&metadata).unwrap_or_default();
        let forked_from = blobs(db, "select data from parent_references order by idx")?
            .iter()
            .filter_map(|reference| Message::parse(reference))
            .find(|reference| reference.number(5) == Some(FORK))
            .and_then(|reference| session_id(reference.text(6)?));
        let parent = metadata
            .text(5)
            .and_then(session_id)
            .filter(|_| forked_from.is_none());

        Ok(HistoryOrigin {
            folder: metadata_folder(&metadata),
            repository: None,
            parent,
            forked_from,
        })
    })
}

fn model(chat: &Message) -> Option<String> {
    let shown = chat.text(21).and_then(|name| {
        let name = name.split('(').next()?.trim().to_ascii_lowercase();
        let name = name.replace(' ', "-");
        let name = if name.starts_with("claude-") {
            name.replace('.', "-")
        } else {
            name
        };

        identifier(&json!(name)).map(str::to_owned)
    });

    shown.or_else(|| identifier(&json!(chat.text(19)?)).map(str::to_owned))
}

#[derive(Debug, PartialEq, Eq)]
struct Usage {
    id: Option<String>,
    uncached: u64,
    cached: u64,
    write: u64,
    output: u64,
    reasoning: u64,
}

impl Usage {
    fn read(stats: &Message) -> Option<Self> {
        let count = |field| stats.number(field).unwrap_or_default();
        let id = [11, 7, 12]
            .into_iter()
            .find_map(|field| identifier(&json!(stats.text(field)?)).map(str::to_owned));
        let usage = Self {
            id,
            uncached: count(2),
            cached: count(5),
            write: count(4),
            output: count(3).max(count(9).saturating_add(count(10))),
            reasoning: count(9),
        };
        let total = [usage.uncached, usage.cached, usage.write, usage.output]
            .into_iter()
            .fold(0, u64::saturating_add);

        (total > 0).then_some(usage)
    }

    fn repeats(&self, other: &Self) -> bool {
        match &self.id {
            Some(id) => other.id.as_ref() == Some(id),
            None => {
                (self.uncached, self.cached, self.write, self.output)
                    == (other.uncached, other.cached, other.write, other.output)
            }
        }
    }
}

#[derive(Debug)]
struct Generation {
    index: i64,
    step: u64,
    model: Option<String>,
    usage: Vec<Usage>,
}

impl Generation {
    fn read(index: i64, stored: &[u8]) -> Self {
        let generation = Message::parse(stored).unwrap_or_default();
        let chat = generation.message(1).unwrap_or_default();
        let retries = chat.messages(17);
        let reports = chat
            .message(4)
            .into_iter()
            .chain(retries.iter().filter_map(|retry| retry.message(2)));
        let mut usage: Vec<Usage> = Vec::new();

        for report in reports.filter_map(|report| Usage::read(&report)) {
            if !usage.iter().any(|counted| report.repeats(counted)) {
                usage.push(report);
            }
        }

        Self {
            index,
            step: generation.numbers(2).into_iter().min().unwrap_or_default(),
            model: model(&chat),
            usage,
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct Conversation {
    folder: Option<String>,
    generations: VecDeque<Generation>,
}

impl Conversation {
    pub(super) fn read(log: &str, transcript: &Transcript) -> io::Result<Self> {
        read_database(log, |db| {
            let metadata = stored_metadata(db)?;
            let generations = db
                .prepare("select idx,data from gen_metadata where idx>=?1 order by idx")?
                .query_map([transcript.next_generation], |row| {
                    Ok(Generation::read(row.get(0)?, row.get_ref(1)?.as_blob()?))
                })?
                .collect::<rusqlite::Result<_>>()?;

            Ok(Self {
                folder: Message::parse(&metadata).as_ref().and_then(metadata_folder),
                generations,
            })
        })
    }

    fn generated_by(&mut self, step: u64) -> impl Iterator<Item = Generation> + '_ {
        std::iter::from_fn(move || {
            self.generations
                .front()
                .is_some_and(|generation| generation.step <= step)
                .then(|| self.generations.pop_front())
                .flatten()
        })
    }
}

pub(super) fn recorded_at(row: &Value) -> Option<Utc> {
    row["created_at"].as_str().and_then(Utc::parse)
}

pub(super) fn is_result(row: &Value) -> bool {
    row["source"] == "MODEL"
        && row["type"].as_str().is_some_and(|kind| {
            ![
                USER_INPUT,
                REPLY,
                CHECKPOINT,
                ERROR,
                SYSTEM_MESSAGE,
                HISTORY,
            ]
            .contains(&kind)
        })
}

fn prompt(content: &str) -> &str {
    content
        .split_once("<USER_REQUEST>")
        .and_then(|(_, rest)| rest.rsplit_once("</USER_REQUEST>"))
        .map_or(content, |(request, _)| request)
        .trim()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct OpenCall {
    id: String,
    result_step: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Result {
    step: u64,
    at: Option<Utc>,
    body: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
    at: Option<Utc>,
    model: Option<String>,
    replied: Option<u64>,
    next_generation: i64,
    calls: Vec<OpenCall>,
    early: Vec<Result>,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        conversation: &mut Conversation,
        session: &str,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let row = row.unwrap_or(&Value::Null);

        self.at = recorded_at(row).or(self.at);

        if !self.started {
            emit(json!({
                "kind":"session","body":conversation.folder.as_deref().unwrap_or_default(),
                "at":self.at,"model":null,"turn":null
            }))?;
            self.started = true;
        }

        let (Some(step), Some(kind)) = (row["step_index"].as_u64(), row["type"].as_str()) else {
            return emit(json!({"kind":"gap","at":self.at,"model":null,"turn":null}));
        };
        let mut reply_usage = Vec::new();

        let generations = (!is_result(row)).then(|| conversation.generated_by(step));

        for generation in generations.into_iter().flatten() {
            let is_reply = kind == REPLY && generation.step == step;

            self.next_generation = generation.index + 1;
            if is_reply {
                self.model.clone_from(&generation.model);
            }
            for (place, usage) in generation.usage.iter().enumerate() {
                let key = usage
                    .id
                    .clone()
                    .unwrap_or_else(|| format!("{session}:{}:{place}", generation.index));
                let mut event = json!({
                    "kind":"usage","at":self.at,"model":generation.model,"turn":null,
                    "request":null,"last":null,"total":null,
                    "response":{
                        "message":format!("antigravity:{key}"),
                        "uncached":usage.uncached,"cached":usage.cached,"cacheWrite":usage.write,
                        "output":usage.output,"reasoning":usage.reasoning
                    }
                });

                if is_reply && place == 0 {
                    reply_usage.push(event);
                } else {
                    event["background"] = json!(true);
                    emit(event)?;
                }
            }
        }

        self.events(row, step, kind, reply_usage)
            .into_iter()
            .try_for_each(|mut event| {
                if event["kind"] != "usage" {
                    let is_reply = matches!(event["kind"].as_str(), Some("assistant" | "call"));

                    if event.get("at").is_none() {
                        event["at"] = json!(self.at);
                    }
                    event["model"] = json!(self.model.as_deref().filter(|_| is_reply));
                    event["turn"] = Value::Null;
                }
                emit(event)
            })
    }

    fn events(&mut self, row: &Value, step: u64, kind: &str, usage: Vec<Value>) -> Vec<Value> {
        let content = row["content"].as_str().map(str::trim).unwrap_or_default();
        let message = |kind: &str, body: &str| {
            (!body.is_empty()).then(|| json!({"kind":kind,"body":clean(body)}))
        };

        match kind {
            USER_INPUT => message("user", prompt(content)).into_iter().collect(),
            SYSTEM_MESSAGE => message("developer", content).into_iter().collect(),
            CHECKPOINT => message("compaction", content).into_iter().collect(),
            REPLY => message("assistant", content)
                .into_iter()
                .chain(usage)
                .chain(self.reply(row, step))
                .collect(),
            _ if is_result(row) => {
                let result = Result {
                    step,
                    at: self.at,
                    body: clean(content),
                };

                if self.calls.is_empty() && self.replied.is_none_or(|replied| replied < step) {
                    self.early.push(result);
                    Vec::new()
                } else {
                    vec![self.result(result)]
                }
            }
            _ => Vec::new(),
        }
    }

    fn reply(&mut self, row: &Value, step: u64) -> Vec<Value> {
        let made = row["tool_calls"].as_array().map_or(&[][..], Vec::as_slice);
        let mut events = Vec::new();

        self.replied = Some(step);
        for (place, call) in made.iter().enumerate() {
            let Some(name) = identifier(&call["name"]) else {
                events.push(json!({"kind":"gap"}));
                continue;
            };
            let arguments = call["args"].to_string();
            let digest = &sha256_hex(arguments.as_bytes())[..DIGEST_LENGTH];
            let id = format!("antigravity:{step}:{place}:{digest}");

            events.push(json!({
                "kind":"call","call":id,"name":name,"body":clean(&arguments)
            }));
            self.calls.push(OpenCall {
                id,
                result_step: step + 1 + place as u64,
            });
        }

        let mut early = std::mem::take(&mut self.early);

        early.sort_by_key(|result| result.step);
        events.extend(early.into_iter().map(|result| self.result(result)));
        events
    }

    fn result(&mut self, result: Result) -> Value {
        let place = self
            .calls
            .iter()
            .position(|call| call.result_step == result.step)
            .or_else(|| {
                self.calls
                    .iter()
                    .position(|call| call.result_step < result.step)
            });

        place.map_or_else(
            || json!({"kind":"gap","at":result.at}),
            |place| {
                let call = self.calls.remove(place);

                json!({"kind":"result","call":call.id,"body":result.body,"at":result.at})
            },
        )
    }
}

#[cfg(test)]
pub(super) fn example(home: &crate::test_support::Sandbox) -> SessionFile {
    let session = "0f8fad5b-d9cb-469f-a165-70867728950e";
    let brain = PathBuf::from(home.path("brain"));
    let conversations = PathBuf::from(home.path("conversations"));
    let log = brain.join(session).join(LOG);

    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::create_dir_all(&conversations).unwrap();
    std::fs::write(
        &log,
        include_str!("../../tests/fixtures/activity/antigravity.jsonl"),
    )
    .unwrap();
    Connection::open(conversations.join(format!("{session}.db")))
        .unwrap()
        .execute_batch(include_str!(
            "../../tests/fixtures/activity/antigravity.sql"
        ))
        .unwrap();
    list(&brain).remove(0)
}
