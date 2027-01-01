use std::collections::{BTreeMap, BTreeSet};
use std::fs::DirEntry;
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::antigravity_results::{Made, Results};
use super::content::{clean, identifier, is_token_count, tokens};
use super::protobuf::Message;
use super::sources::{SessionFile, Source, session_file};
use super::sqlite::{self, is_busy};
use super::{antigravity_tasks, origin};
use crate::config::is_uuid;
use crate::protocol::{HistoryOrigin, HistoryTool, Recording};
use crate::sha256_hex;
use crate::time::Utc;

const LOG: &str = ".system_generated/logs/transcript_full.jsonl";
const LOG_DEPTH: usize = 4;
const FORK: u64 = 2;
const DIGEST_LENGTH: usize = 12;
const LATE_REPLIES: usize = 8;
const EFFORTS: [&str; 3] = ["-high", "-medium", "-low"];

pub(super) const USER_INPUT: &str = "USER_INPUT";
pub(super) const REPLY: &str = "PLANNER_RESPONSE";
pub(super) const CHECKPOINT: &str = "CHECKPOINT";
pub(super) const ERROR: &str = "ERROR_MESSAGE";
const SYSTEM_MESSAGE: &str = "SYSTEM_MESSAGE";
const HISTORY: &str = "CONVERSATION_HISTORY";

fn folders_in(parent: &Path) -> impl Iterator<Item = DirEntry> + use<> {
    parent
        .read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
}

pub(super) fn homes(user: &Path, t3_code_homes: impl Iterator<Item = PathBuf>) -> Vec<PathBuf> {
    let own = folders_in(&user.join(".gemini"))
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .and_then(|name| name.strip_prefix("antigravity"))
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
        })
        .map(|entry| entry.path());
    let in_t3_code = t3_code_homes
        .flat_map(|home| ["userdata", "dev"].map(|state| home.join(state)))
        .flat_map(|state| folders_in(&state.join("providers/antigravity")))
        .map(|instance| instance.path().join("antigravity-acp"));

    own.chain(in_t3_code).collect()
}

pub(super) fn list(root: &Path) -> Vec<SessionFile> {
    folders_in(root)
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
        .map(antigravity_tasks::with_tasks)
        .collect()
}

fn database(log: &str) -> Option<PathBuf> {
    let session = Path::new(log).ancestors().nth(LOG_DEPTH - 1)?;
    let home = session.parent()?.parent()?;
    let name = format!("{}.db", session.file_name()?.to_str()?);

    Some(home.join("conversations").join(name))
}

fn write_ahead_log(database: &Path) -> PathBuf {
    database.with_extension("db-wal")
}

fn open_without_adding_files(database: &Path) -> io::Result<rusqlite::Result<Connection>> {
    let has_unmerged_changes = write_ahead_log(database)
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.len() > 0);
    let has_shared_memory = database.with_extension("db-shm").exists();

    match (has_unmerged_changes, has_shared_memory) {
        (true, false) => Err(io::ErrorKind::ResourceBusy.into()),
        (true, true) => Ok(sqlite::open(database)),
        (false, _) => Ok(sqlite::open_immutable(database)),
    }
}

fn changed_with_database(file: SessionFile) -> SessionFile {
    let Some(path) = database(&file.path) else {
        return file;
    };

    file.changed_with(&path)
        .changed_with(&write_ahead_log(&path))
}

#[derive(Default)]
pub(super) struct Workspace {
    pub origin: HistoryOrigin,
    pub folders: Vec<String>,
}

impl Workspace {
    pub(super) fn is_placed(&self) -> bool {
        !self.folders.is_empty() || self.origin.parent.is_some()
    }
}

fn read_database<T: Default>(
    file: &SessionFile,
    read: impl FnOnce(&Connection, Workspace) -> rusqlite::Result<T>,
) -> io::Result<T> {
    let Some(path) = database(&file.path).filter(|path| path.is_file()) else {
        return if file.screened.is_some() {
            Err(io::ErrorKind::ResourceBusy.into())
        } else {
            Ok(T::default())
        };
    };

    let result = open_without_adding_files(&path)?.and_then(|db| {
        let snapshot = db.unchecked_transaction()?;
        let workspace = workspace_in(&snapshot)?;
        if file
            .screened
            .as_ref()
            .is_some_and(|screened| !workspace.is_placed() || !screened.includes(&workspace))
        {
            return Ok(None);
        }
        read(&snapshot, workspace).map(Some)
    });
    match result {
        Ok(Some(contents)) => Ok(contents),
        Ok(None) => Err(io::ErrorKind::ResourceBusy.into()),
        Err(error) if is_busy(&error) || file.screened.is_some() => {
            Err(io::ErrorKind::ResourceBusy.into())
        }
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

fn metadata_folders(metadata: &Message) -> Vec<String> {
    let workspaces = metadata.messages(1);

    workspaces
        .iter()
        .filter_map(|workspace| workspace.text(1))
        .chain(metadata.texts(7))
        .filter_map(folder)
        .collect()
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

pub(super) fn workspace(file: &SessionFile) -> io::Result<Workspace> {
    read_database(file, |_, workspace| Ok(workspace))
}

pub(super) fn origin(file: &SessionFile) -> io::Result<HistoryOrigin> {
    Ok(workspace(file)?.origin)
}

fn workspace_in(db: &Connection) -> rusqlite::Result<Workspace> {
    let metadata = stored_metadata(db)?;
    let metadata = Message::parse(&metadata).unwrap_or_default();
    let folders = metadata_folders(&metadata);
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

    Ok(Workspace {
        origin: HistoryOrigin {
            folder: folders.first().cloned(),
            repository: None,
            parent,
            forked_from,
        },
        folders,
    })
}

fn internal_model(name: &str) -> Option<String> {
    let name = json!(name);
    let name = identifier(&name)?;
    let without_effort = EFFORTS
        .iter()
        .find_map(|effort| name.strip_suffix(effort))
        .filter(|_| name.starts_with("gemini-"));

    Some(without_effort.unwrap_or(name).to_owned())
}

fn shown_model(name: &str) -> Option<String> {
    let name = name.split('(').next()?.trim().to_ascii_lowercase();
    let name = name.replace(' ', "-");
    let name = if name.starts_with("claude-") {
        name.replace('.', "-")
    } else {
        name
    };

    identifier(&json!(name)).map(str::to_owned)
}

fn generation_model(chat: &Message) -> Option<String> {
    chat.text(21)
        .and_then(shown_model)
        .or_else(|| chat.text(19).and_then(internal_model))
}

fn step_model(metadata: &Message) -> Option<String> {
    let model = metadata.message(24)?;

    [12, 8]
        .into_iter()
        .find_map(|field| model.text(field).and_then(internal_model))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Usage {
    id: Option<String>,
    model: Option<u64>,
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
            model: stats.number(1),
            counts,
            reasoning: count(9),
        })
    }

    fn agrees_on_model(&self, other: &Self) -> bool {
        let models = self.model.zip(other.model);

        models.is_none_or(|(model, other)| model == other)
    }

    fn is_same_reply(&self, other: &Self) -> bool {
        let ids = self.id.as_ref().zip(other.id.as_ref());

        ids.is_none_or(|(id, other)| id == other) && self.agrees_on_model(other)
    }

    fn repeats(&self, other: &Self) -> bool {
        match (&self.id, &other.id) {
            (Some(id), Some(other)) => id == other,
            _ => self.counts == other.counts && self.agrees_on_model(other),
        }
    }

    fn merge(&mut self, other: Self) {
        self.id = self.id.take().or(other.id);
        self.model = self.model.or(other.model);
        self.counts = std::array::from_fn(|kind| self.counts[kind].max(other.counts[kind]));
        self.reasoning = self.reasoning.max(other.reasoning);
    }
}

#[derive(Debug, Default)]
struct Response {
    generation: Option<i64>,
    model: Option<String>,
    primary: Option<Usage>,
    retries: Vec<Usage>,
    primary_is_sum: bool,
}

impl Response {
    fn read(model: Option<String>, usage: Option<Message>, retries: &[Message]) -> Self {
        let mut response = Self {
            generation: None,
            model,
            primary: usage.as_ref().and_then(Usage::read),
            retries: retries
                .iter()
                .filter_map(|retry| Usage::read(&retry.message(2)?))
                .collect(),
            primary_is_sum: false,
        };

        response.primary_is_sum = response.retries_make_primary();
        response
    }

    fn retries_make_primary(&self) -> bool {
        let sum = self.retries.iter().fold([0; 4], |sum: [u64; 4], retry| {
            std::array::from_fn(|kind| sum[kind] + retry.counts[kind])
        });

        self.retries.len() > 1
            && self
                .primary
                .as_ref()
                .is_some_and(|primary| primary.counts == sum)
    }

    fn merge_step(&mut self, other: Self) {
        let mut unmatched: Vec<usize> = (0..self.retries.len()).collect();
        let mut retries = other.retries;

        self.model = self.model.take().or(other.model);
        match (&mut self.primary, other.primary) {
            (Some(primary), Some(usage)) if usage.is_same_reply(primary) => primary.merge(usage),
            (Some(_), Some(usage)) => retries.push(usage),
            (primary, usage) => *primary = primary.take().or(usage),
        }
        for retry in retries {
            let same = unmatched
                .iter()
                .position(|place| retry.repeats(&self.retries[*place]));

            match same {
                Some(same) => self.retries[unmatched.remove(same)].merge(retry),
                None => self.retries.push(retry),
            }
        }
        self.primary_is_sum |= other.primary_is_sum || self.retries_make_primary();
    }

    fn has_id_of(&self, other: &Self) -> bool {
        let id = |response: &Self| response.primary.as_ref()?.id.clone();

        id(other).is_some_and(|other| id(self) == Some(other))
    }

    fn attempts(&self) -> Vec<&Usage> {
        let Some(primary) = &self.primary else {
            return self.retries.iter().collect();
        };

        if self.primary_is_sum {
            let is_answer = |retry: &&Usage| retry.id.is_some() && retry.id == primary.id;
            let (answer, failed): (Vec<_>, Vec<_>) = self.retries.iter().partition(is_answer);

            return answer.into_iter().chain(failed).collect();
        }

        let mut has_primary = false;
        let distinct = self.retries.iter().filter(|retry| {
            let repeats = retry.repeats(primary) && !(has_primary && retry.id.is_none());

            has_primary |= repeats;
            !repeats
        });

        std::iter::once(primary).chain(distinct).collect()
    }

    fn model_of(&self, usage: &Usage) -> Option<&str> {
        let answered_by = self.primary.as_ref().and_then(|primary| primary.model);
        let is_other_model = usage
            .model
            .zip(answered_by)
            .is_some_and(|(model, answered_by)| model != answered_by);

        self.model.as_deref().filter(|_| !is_other_model)
    }
}

#[derive(Debug, Default)]
pub(super) struct Conversation {
    folder: Option<String>,
    responses: BTreeMap<u64, Vec<Response>>,
    open_generations: BTreeSet<i64>,
    generations_end: i64,
}

impl Conversation {
    pub(super) fn read(file: &SessionFile, transcript: &Transcript) -> io::Result<Self> {
        read_database(file, |db, workspace| {
            let generations = blobs(
                db,
                "select idx,data from gen_metadata where idx>=?1 order by idx",
                transcript.next_generation,
            )?;
            let steps = blobs(
                db,
                "select idx,metadata from steps where idx>=?1 and metadata is not null",
                transcript.first_open_step().try_into().unwrap_or(i64::MAX),
            )?;
            let mut responses: BTreeMap<u64, Vec<Response>> = BTreeMap::new();
            let generations_end = generations
                .last()
                .map_or(transcript.next_generation, |(index, _)| index + 1);

            let open_generations = generations.iter().map(|(index, _)| *index).collect();

            for (index, stored) in generations {
                let generation = Message::parse(&stored).unwrap_or_default();
                let chat = generation.message(1).unwrap_or_default();
                let step = generation.numbers(2).into_iter().min().unwrap_or_default();
                let response =
                    Response::read(generation_model(&chat), chat.message(4), &chat.messages(17));

                responses.entry(step).or_default().push(Response {
                    generation: Some(index),
                    ..response
                });
            }
            for (step, stored) in steps {
                let (Ok(step), Some(metadata)) = (step.try_into(), Message::parse(&stored)) else {
                    continue;
                };
                let response = Response::read(
                    step_model(&metadata),
                    metadata.message(9),
                    &metadata.messages(28),
                );

                if response.model.is_none() && response.attempts().is_empty() {
                    continue;
                }

                let answers = responses.entry(step).or_default();
                let same = answers
                    .iter()
                    .position(|answer| answer.has_id_of(&response))
                    .or(answers.len().checked_sub(1));

                match same {
                    Some(same) => answers[same].merge_step(response),
                    None => answers.push(response),
                }
            }

            Ok(Self {
                folder: workspace.origin.folder,
                responses,
                open_generations,
                generations_end,
            })
        })
    }

    fn next_generation(&self) -> i64 {
        self.open_generations
            .first()
            .copied()
            .unwrap_or(self.generations_end)
    }

    fn take_until(&mut self, step: u64) -> BTreeMap<u64, Vec<Response>> {
        let later = self.responses.split_off(&(step + 1));

        let taken = std::mem::replace(&mut self.responses, later);

        for response in taken.values().flatten() {
            if let Some(generation) = response.generation {
                self.open_generations.remove(&generation);
            }
        }
        taken
    }
}

pub(super) fn step_of(row: &Value) -> Option<(u64, &str)> {
    let kind = match row["type"].as_str()? {
        "GENERIC" if row["exit_code"].is_i64() => "RUN_COMMAND",
        kind => kind,
    };

    Some((tokens(row, "step_index")?, kind))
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

pub(super) fn digest(text: &str) -> String {
    sha256_hex(clean(text).as_bytes())[..DIGEST_LENGTH].to_owned()
}

pub(super) fn prompt(content: &str) -> &str {
    content
        .split_once("<USER_REQUEST>")
        .and_then(|(_, rest)| rest.rsplit_once("</USER_REQUEST>"))
        .map_or(content, |(request, _)| request)
        .trim()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Output {
    at: Option<Utc>,
    body: String,
}

fn result_event((call, output): (Option<String>, Output)) -> Value {
    match call {
        Some(call) => json!({"kind":"result","call":call,"body":output.body,"at":output.at}),
        None => json!({"kind":"gap","at":output.at}),
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
    at: Option<Utc>,
    model: Option<String>,
    next_step: u64,
    next_generation: i64,
    uncounted: BTreeMap<u64, Option<Utc>>,
    results: Results<Output>,
    #[serde(default)]
    tasks: Option<antigravity_tasks::Recorded>,
}

impl Transcript {
    pub(super) fn matches_tasks(&self, file: &SessionFile) -> bool {
        antigravity_tasks::Recorded::matches(self.tasks.as_ref(), file)
    }

    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        conversation: &mut Conversation,
        file: &SessionFile,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let row = row.unwrap_or(&Value::Null);

        self.at = recorded_at(row).or(self.at);

        if !self.started {
            self.tasks.get_or_insert_default();
            emit(json!({
                "kind":"session","body":conversation.folder.as_deref().unwrap_or_default(),
                "at":self.at,"model":null,"turn":null
            }))?;
            self.started = true;
        }

        let Some((step, kind)) = step_of(row) else {
            return emit(json!({"kind":"gap","at":self.at,"model":null,"turn":null}));
        };
        let reply_usage = if is_result(row) {
            Vec::new()
        } else {
            self.count(step, kind == REPLY, conversation, &mut emit)?
        };

        self.events(row, step, kind, reply_usage, file)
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

    fn first_open_step(&self) -> u64 {
        self.uncounted
            .first_key_value()
            .map_or(self.next_step, |(step, _)| *step.min(&self.next_step))
    }

    fn count(
        &mut self,
        step: u64,
        is_reply: bool,
        conversation: &mut Conversation,
        emit: &mut impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<Vec<Value>> {
        let mut reply_usage = Vec::new();

        if is_reply {
            self.uncounted.insert(step, self.at);
            self.model = None;
        }
        for (answered, responses) in conversation.take_until(step) {
            let attempts: Vec<_> = responses
                .iter()
                .flat_map(|response| {
                    let attempts = response.attempts().into_iter();

                    attempts.map(|usage| (response.model_of(usage), usage))
                })
                .collect();
            let is_new = answered >= self.next_step;
            let waited = if attempts.is_empty() {
                None
            } else {
                self.uncounted.remove(&answered)
            };

            if is_reply && answered == step {
                self.model = responses.iter().find_map(|response| response.model.clone());
            }
            if waited.is_none() && !is_new {
                continue;
            }

            let at = waited.unwrap_or(self.at);

            for (place, (model, usage)) in attempts.into_iter().enumerate() {
                let [uncached, cached, write, output] = usage.counts;
                let key = usage.id.clone().unwrap_or_else(|| {
                    let at = at.map(Utc::millis).unwrap_or_default();

                    format!("{at}:{answered}:{place}:{output}")
                });
                let mut event = json!({
                    "kind":"usage","at":at,"model":model,"turn":null,
                    "request":null,"last":null,"total":null,
                    "response":{
                        "message":format!("antigravity:{key}"),
                        "uncached":uncached,"cached":cached,"cacheWrite":write,
                        "output":output,"reasoning":usage.reasoning
                    }
                });

                if is_reply && answered == step && place == 0 {
                    reply_usage.push(event);
                } else {
                    event["background"] = json!(true);
                    emit(event)?;
                }
            }
        }
        while self.uncounted.len() > LATE_REPLIES {
            self.uncounted.pop_first();
        }
        self.next_step = self.next_step.max(step + 1);
        self.next_generation = self.next_generation.max(conversation.next_generation());
        Ok(reply_usage)
    }

    fn events(
        &mut self,
        row: &Value,
        step: u64,
        kind: &str,
        usage: Vec<Value>,
        file: &SessionFile,
    ) -> Vec<Value> {
        let content = row["content"].as_str().map(str::trim).unwrap_or_default();
        let message = |kind: &str, body: &str| {
            (!body.is_empty()).then(|| json!({"kind":kind,"body":clean(body)}))
        };

        match kind {
            USER_INPUT => self
                .settle_before(step)
                .into_iter()
                .chain(message("user", prompt(content)))
                .collect(),
            SYSTEM_MESSAGE => message("developer", content).into_iter().collect(),
            CHECKPOINT => message("compaction", content).into_iter().collect(),
            REPLY => self
                .settle_before(step)
                .into_iter()
                .chain(message("assistant", content))
                .chain(usage)
                .chain(self.reply(row, step))
                .collect(),
            _ if is_result(row) => {
                let mut body = clean(content);
                if kind == "RUN_COMMAND"
                    && row["status"] == "RUNNING"
                    && let Some(text) = self
                        .tasks
                        .as_mut()
                        .and_then(|known| known.output(file, step))
                {
                    if !body.is_empty() {
                        body.push('\n');
                    }
                    body.push_str(&clean(&text));
                }
                let output = Output { at: self.at, body };

                self.results
                    .receive(step, kind, output)
                    .map(result_event)
                    .into_iter()
                    .collect()
            }
            _ => Vec::new(),
        }
    }

    fn settle_before(&mut self, step: u64) -> Vec<Value> {
        self.results
            .settle_before(step)
            .into_iter()
            .map(result_event)
            .collect()
    }

    fn reply(&mut self, row: &Value, step: u64) -> Vec<Value> {
        let requested = row["tool_calls"].as_array().map_or(&[][..], Vec::as_slice);
        let mut events = Vec::new();
        let mut made = Vec::new();

        for (place, call) in (0..).zip(requested) {
            let Some(name) = identifier(&call["name"]) else {
                events.push(json!({"kind":"gap"}));
                continue;
            };
            let arguments = clean(&call["args"].to_string());
            let digest = digest(&arguments);
            let id = format!("antigravity:{step}:{place}:{digest}");

            events.push(json!({"kind":"call","call":id,"name":name,"body":arguments}));
            made.push(Made {
                id,
                name: name.to_owned(),
                place,
            });
        }

        let settled = self.results.reply(step, requested.len(), made);

        events.extend(settled.into_iter().map(result_event));
        events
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
