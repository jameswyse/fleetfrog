use std::collections::{BTreeMap, VecDeque};
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, identifier, is_token_count};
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
const EFFORTS: [&str; 3] = ["-high", "-medium", "-low"];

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
        .map(changed_with_database)
        .collect()
}

fn database(log: &str) -> Option<PathBuf> {
    let session = Path::new(log).ancestors().nth(LOG_DEPTH - 1)?;
    let home = session.parent()?.parent()?;
    let name = format!("{}.db", session.file_name()?.to_str()?);

    Some(home.join("conversations").join(name))
}

fn changed_with_database(file: SessionFile) -> SessionFile {
    let Some(path) = database(&file.path) else {
        return file;
    };

    [path.with_extension("db-wal"), path]
        .iter()
        .filter_map(|path| path.symlink_metadata().ok())
        .fold(file, SessionFile::changed_with)
}

fn is_busy(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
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
        Err(error) if is_busy(&error) => Err(io::ErrorKind::ResourceBusy.into()),
        Err(_) => Ok(T::default()),
    }
}

fn blobs(db: &Connection, query: &str, from: i64) -> rusqlite::Result<Vec<(i64, Vec<u8>)>> {
    let read = || {
        db.prepare(query)?
            .query_map([from], |row| {
                let blob = row.get_ref(1)?.as_blob().unwrap_or_default();

                Ok((row.get(0)?, blob.to_vec()))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
    };

    read().or_else(|error| {
        if is_busy(&error) {
            Err(error)
        } else {
            Ok(Vec::new())
        }
    })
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
        .or_else(|| metadata.texts(7).find_map(folder))
}

fn session_id(id: &str) -> Option<String> {
    is_uuid(id).then(|| id.to_ascii_lowercase())
}

fn stored_metadata(db: &Connection) -> rusqlite::Result<Vec<u8>> {
    let stored = blobs(
        db,
        "select ?1,data from trajectory_metadata_blob where id='main'",
        0,
    )?;

    Ok(stored
        .into_iter()
        .next()
        .map(|(_, data)| data)
        .unwrap_or_default())
}

pub(super) fn origin(file: &SessionFile) -> io::Result<HistoryOrigin> {
    read_database(&file.path, |db| {
        let metadata = stored_metadata(db)?;
        let metadata = Message::parse(&metadata).unwrap_or_default();
        let references = blobs(
            db,
            "select idx,data from parent_references where idx>=?1 order by idx",
            0,
        )?;
        let forked_from = references
            .iter()
            .filter_map(|(_, reference)| Message::parse(reference))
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

    shown.or_else(|| {
        let name = json!(chat.text(19)?);
        let name = identifier(&name)?;
        let effort = EFFORTS
            .iter()
            .find_map(|effort| name.strip_suffix(effort))
            .filter(|_| name.starts_with("gemini-"));

        Some(effort.unwrap_or(name).to_owned())
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Usage {
    id: Option<String>,
    counts: [u64; 4],
    reasoning: u64,
}

impl Usage {
    fn read(stats: &Message) -> Option<Self> {
        let count = |field| stats.number(field).unwrap_or_default();
        let id = [11, 7, 12]
            .into_iter()
            .find_map(|field| identifier(&json!(stats.text(field)?)).map(str::to_owned));
        let output = count(3).max(count(9).saturating_add(count(10)));
        let counts = [count(2), count(5), count(4), output];
        let total = counts.into_iter().fold(0, u64::saturating_add);

        (total > 0 && is_token_count(total)).then(|| Self {
            id,
            counts,
            reasoning: count(9),
        })
    }

    fn repeats(&self, other: &Self) -> bool {
        match (&self.id, &other.id) {
            (Some(id), Some(other)) => id == other,
            _ => self.counts == other.counts,
        }
    }

    fn attempts(primary: Option<&Message>, retries: &[Message]) -> Vec<Self> {
        let retries: Vec<Self> = retries
            .iter()
            .filter_map(|retry| Self::read(&retry.message(2)?))
            .collect();
        let Some(primary) = primary.and_then(Self::read) else {
            return retries;
        };
        let sum = retries.iter().fold([0; 4], |sum: [u64; 4], retry| {
            std::array::from_fn(|kind| sum[kind] + retry.counts[kind])
        });

        if retries.len() > 1 && sum == primary.counts {
            return vec![primary];
        }

        let mut has_primary = false;
        let distinct = retries.into_iter().filter(|retry| {
            let repeats = retry.repeats(&primary) && !(has_primary && retry.id.is_none());

            has_primary |= repeats;
            !repeats
        });
        let distinct: Vec<Self> = distinct.collect();

        std::iter::once(primary).chain(distinct).collect()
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

        Self {
            index,
            step: generation.numbers(2).into_iter().min().unwrap_or_default(),
            model: model(&chat),
            usage: Usage::attempts(chat.message(4).as_ref(), &chat.messages(17)),
        }
    }

    fn add_from_step(&mut self, step: Vec<Usage>) {
        let unknown: Vec<Usage> = step
            .into_iter()
            .filter(|usage| !self.usage.iter().any(|known| usage.repeats(known)))
            .collect();

        self.usage.extend(unknown);
    }
}

#[derive(Debug, Default)]
pub(super) struct Conversation {
    folder: Option<String>,
    generations: VecDeque<Generation>,
    steps: BTreeMap<u64, Vec<Usage>>,
}

impl Conversation {
    pub(super) fn read(log: &str, transcript: &Transcript) -> io::Result<Self> {
        read_database(log, |db| {
            let metadata = stored_metadata(db)?;
            let generations = blobs(
                db,
                "select idx,data from gen_metadata where idx>=?1 order by idx",
                transcript.next_generation,
            )?;
            let next_step = transcript.replied.map_or(0, |replied| replied + 1);
            let steps = blobs(
                db,
                "select idx,metadata from steps where idx>=?1 and metadata is not null",
                next_step.try_into().unwrap_or(i64::MAX),
            )?;

            Ok(Self {
                folder: Message::parse(&metadata).as_ref().and_then(metadata_folder),
                generations: generations
                    .iter()
                    .map(|(index, stored)| Generation::read(*index, stored))
                    .collect(),
                steps: steps
                    .iter()
                    .filter_map(|(step, stored)| {
                        let metadata = Message::parse(stored)?;
                        let usage =
                            Usage::attempts(metadata.message(9).as_ref(), &metadata.messages(28));

                        (!usage.is_empty()).then_some(((*step).try_into().ok()?, usage))
                    })
                    .collect(),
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
    reply: u64,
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
        let mut generations: Vec<Generation> = if is_result(row) {
            Vec::new()
        } else {
            conversation.generated_by(step).collect()
        };

        if kind == REPLY
            && let Some(usage) = conversation.steps.remove(&step)
        {
            match generations.iter_mut().find(|made| made.step == step) {
                Some(generation) => generation.add_from_step(usage),
                None => generations.push(Generation {
                    index: self.next_generation - 1,
                    step,
                    model: self.model.clone(),
                    usage,
                }),
            }
        }

        for generation in generations {
            let is_reply = kind == REPLY && generation.step == step;

            self.next_generation = generation.index + 1;
            if is_reply {
                self.model.clone_from(&generation.model);
            }
            for (place, usage) in generation.usage.iter().enumerate() {
                let [uncached, cached, write, output] = usage.counts;
                let at = self.at.map(Utc::millis).unwrap_or_default();
                let key = usage
                    .id
                    .clone()
                    .unwrap_or_else(|| format!("{at}:{}:{place}:{output}", generation.step));
                let mut event = json!({
                    "kind":"usage","at":self.at,"model":generation.model,"turn":null,
                    "request":null,"last":null,"total":null,
                    "response":{
                        "message":format!("antigravity:{key}"),
                        "uncached":uncached,"cached":cached,"cacheWrite":write,
                        "output":output,"reasoning":usage.reasoning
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
            USER_INPUT => self
                .results_before(step)
                .into_iter()
                .chain(message("user", prompt(content)))
                .collect(),
            SYSTEM_MESSAGE => message("developer", content).into_iter().collect(),
            CHECKPOINT => message("compaction", content).into_iter().collect(),
            REPLY => self
                .results_before(step)
                .into_iter()
                .chain(message("assistant", content))
                .chain(usage)
                .chain(self.reply(row, step))
                .collect(),
            _ if is_result(row) => {
                let result = Result {
                    step,
                    at: self.at,
                    body: clean(content),
                };

                let is_expected = self.calls.iter().any(|call| call.result_step == step);

                if !is_expected && self.replied.is_none_or(|replied| replied < step) {
                    self.early.push(result);
                    Vec::new()
                } else {
                    vec![self.result(result)]
                }
            }
            _ => Vec::new(),
        }
    }

    fn results_before(&mut self, step: u64) -> Vec<Value> {
        self.early.sort_by_key(|result| result.step);

        let later = self.early.partition_point(|result| result.step < step);
        let earlier: Vec<Result> = self.early.drain(..later).collect();

        earlier
            .into_iter()
            .map(|result| self.result(result))
            .collect()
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
            let arguments = clean(&call["args"].to_string());
            let digest = &sha256_hex(arguments.as_bytes())[..DIGEST_LENGTH];
            let id = format!("antigravity:{step}:{place}:{digest}");

            events.push(json!({
                "kind":"call","call":id,"name":name,"body":arguments
            }));
            self.calls.push(OpenCall {
                id,
                reply: step,
                result_step: step + 1 + place as u64,
            });
        }

        events.extend(self.results_before(u64::MAX));
        events
    }

    fn result(&mut self, result: Result) -> Value {
        let place = self
            .calls
            .iter()
            .position(|call| call.result_step == result.step)
            .or_else(|| {
                self.calls.iter().position(|call| {
                    Some(call.reply) == self.replied && call.result_step < result.step
                })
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
