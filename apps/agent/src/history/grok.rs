use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use regex::Regex;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{Value, json};

use super::activity::shortened;
use super::content::{clean, identifier, tokens};
use super::grok_calls::RecordedCalls;
use super::origin::folder;
use super::sources::{SessionFile, session_file};
use crate::config::is_uuid;
use crate::protocol::{HistoryTool, Recording};
use crate::sha256_hex;
use crate::time::Utc;

#[derive(Clone, Debug, Default, Serialize)]
pub(super) struct Session {
    pub folder: Option<String>,
    title: Option<String>,
    created: Option<Utc>,
    updated: Option<Utc>,
    pub runs: Vec<Run>,
    #[serde(skip)]
    pub indexes: Vec<PathBuf>,
    #[serde(skip)]
    pub incomplete: bool,
    #[serde(skip)]
    fingerprint: OnceLock<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(super) struct Run {
    turn: u32,
    pub id: Option<String>,
    pub request: Option<String>,
    pub status: Option<String>,
    pub error: Option<String>,
    pub effort: Option<String>,
    model: Option<String>,
    pub started: Option<Utc>,
    pub finished: Option<Utc>,
    counts: Option<Counts>,
    result: Option<String>,
    last_event: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
struct Counts {
    uncached: u64,
    cached: u64,
    write: u64,
    output: u64,
    reasoning: Option<u64>,
}

fn counts(usage: &Value) -> Option<Counts> {
    let input = tokens(usage, "inputTokens")?;
    let cached = tokens(usage, "cacheReadTokens")?;
    let write = tokens(usage, "cacheWriteTokens")?;
    let output = tokens(usage, "outputTokens")?;
    let total = tokens(usage, "totalTokens")?;
    let reasoning = tokens(usage, "reasoningTokens");
    let uncached = if total == input + output {
        input.checked_sub(cached + write)?
    } else if total == input + cached + write + output {
        input
    } else {
        return None;
    };

    Some(Counts {
        uncached,
        cached,
        write,
        output,
        reasoning: reasoning.filter(|n| *n <= output),
    })
}

impl Run {
    fn key(&self) -> String {
        self.id
            .as_deref()
            .map_or_else(|| self.turn.to_string(), |id| sha256_hex(id.as_bytes()))
    }
}

impl Session {
    fn merge(&mut self, other: Self) {
        if self.folder.is_none() || other.folder.is_some() && other.updated > self.updated {
            self.folder = other.folder;
        }
        if self.title.is_none() || other.title.is_some() && other.updated > self.updated {
            self.title = other.title;
        }
        self.created = self.created.into_iter().chain(other.created).min();
        self.updated = self.updated.max(other.updated);
        self.runs.extend(other.runs);
        self.indexes.extend(other.indexes);
    }

    fn reconcile(&mut self) {
        self.runs.sort_by(|a, b| {
            let quality = |r: &Run| Reverse((r.counts.is_some(), r.finished, r.started));
            a.id.cmp(&b.id).then_with(|| quality(a).cmp(&quality(b)))
        });
        self.runs.dedup_by(|other, kept| {
            let is_same = other.id.is_some() && other.id == kept.id;

            if is_same {
                kept.last_event = kept.last_event.max(other.last_event);
            }
            is_same
        });
        self.runs.sort_by_key(|run| (run.turn, run.started));
        if !self.runs.is_empty() {
            self.updated = None;
        }
    }

    pub(super) fn reported_runs(&self) -> BTreeSet<String> {
        self.runs
            .iter()
            .filter(|run| run.counts.is_some())
            .map(Run::key)
            .collect()
    }

    pub(super) fn last_events(&self) -> BTreeMap<String, i64> {
        self.runs
            .iter()
            .filter_map(|run| Some((run.key(), run.last_event?)))
            .collect()
    }

    pub(super) fn fingerprint(&self) -> &str {
        self.fingerprint
            .get_or_init(|| sha256_hex(&serde_json::to_vec(self).unwrap()))
    }
}

fn transcript_answer(result: &str) -> String {
    static EXTRA_LINES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());
    EXTRA_LINES.replace_all(result.trim(), "\n\n").into_owned()
}

type Index = HashMap<String, Session>;

const SETTLED_AFTER: Duration = Duration::from_secs(60);

#[derive(PartialEq, Eq)]
struct FileState {
    inode: u64,
    size: u64,
    modified: SystemTime,
}

impl FileState {
    fn read(path: &Path) -> Option<Self> {
        let metadata = path.symlink_metadata().ok()?;

        Some(Self {
            inode: metadata.ino(),
            size: metadata.size(),
            modified: metadata.modified().ok()?,
        })
    }

    fn is_settled(&self) -> bool {
        self.modified
            .elapsed()
            .is_ok_and(|elapsed| elapsed >= SETTLED_AFTER)
    }
}

#[derive(PartialEq, Eq)]
struct IndexState {
    database: Option<FileState>,
    write_ahead_log: Option<FileState>,
}

impl IndexState {
    fn read(database: &Path) -> Self {
        Self {
            database: FileState::read(database),
            write_ahead_log: FileState::read(&database.with_extension("db-wal")),
        }
    }

    fn is_settled(&self) -> bool {
        [&self.database, &self.write_ahead_log]
            .into_iter()
            .flatten()
            .all(FileState::is_settled)
    }
}

struct ReadIndex {
    state: IndexState,
    sessions: Arc<Index>,
}

static INDEXES: LazyLock<Mutex<HashMap<PathBuf, ReadIndex>>> = LazyLock::new(Default::default);

fn cached_index(path: &Path) -> rusqlite::Result<Arc<Index>> {
    let state = IndexState::read(path);

    if let Some(read) = INDEXES.lock().unwrap().get(path)
        && read.state == state
    {
        return Ok(read.sessions.clone());
    }

    let sessions = Arc::new(index(path)?);

    if state.is_settled() {
        INDEXES.lock().unwrap().insert(
            path.to_path_buf(),
            ReadIndex {
                state,
                sessions: sessions.clone(),
            },
        );
    }

    Ok(sessions)
}

pub(super) fn open_index(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::ZERO)?;
    db.pragma_update(None, "trusted_schema", false)?;
    db.pragma_update(None, "query_only", true)?;
    Ok(db)
}

pub(super) fn records_events(index: &Connection) -> rusqlite::Result<bool> {
    index
        .prepare(
            "select count(*)=4 from pragma_table_info('run_events')
              where name in ('run_id','seq','payload_json','created_at')",
        )?
        .query_one([], |row| row.get(0))
}

fn reasoning_effort(parameters: &str) -> Option<String> {
    let parameters: Value = serde_json::from_str(parameters).ok()?;
    let effort = parameters
        .as_array()?
        .iter()
        .find(|parameter| parameter["id"] == "reasoning_effort")?;

    identifier(&effort["value"]).map(str::to_owned)
}

fn index(path: &Path) -> rusqlite::Result<Index> {
    let mut sessions = HashMap::new();
    let db = open_index(path)?;
    let columns = db
        .prepare("select name from pragma_table_info('runs')")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<BTreeSet<String>, _>>()?;
    let recorded = ["request_id", "status", "error_code", "model_params_json"].map(|column| {
        if columns.contains(column) {
            format!("r.{column}")
        } else {
            "null".to_owned()
        }
    });
    let last_event = if records_events(&db)? {
        "(select max(e.seq) from run_events e where e.run_id=r.run_id)"
    } else {
        "null"
    };
    let mut query = db.prepare(&format!(
        "select a.agent_id,a.workspace_ref,a.name,a.created_at,a.updated_at,
                r.run_id,r.turn_number,r.started_at,r.finished_at,r.model,r.usage_json,r.result,{},{last_event}
           from agents a left join runs r on a.agent_id=r.agent_id",
        recorded.join(",")
    ))?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let text = |column: usize| row.get_ref(column).ok()?.as_str().ok();
        let time = |column| Utc::parse(text(column)?);
        let name = |column| identifier(&Value::from(text(column)?)).map(str::to_owned);
        let Some(id) = text(0) else { continue };
        let session = sessions.entry(id.to_owned()).or_insert_with(|| Session {
            folder: folder(&Value::from(text(1))),
            title: text(2).map(clean),
            created: time(3),
            updated: time(4),
            indexes: vec![path.to_path_buf()],
            ..Session::default()
        });
        if let Ok(turn) = row.get::<_, u32>(6) {
            session.runs.push(Run {
                turn,
                id: name(5),
                request: name(12),
                status: name(13),
                error: text(14).map(shortened),
                effort: text(15).and_then(reasoning_effort),
                model: name(9),
                started: time(7),
                finished: time(8),
                result: text(11).map(transcript_answer).filter(|s| !s.is_empty()),
                last_event: row.get(16)?,
                counts: text(10)
                    .and_then(|raw| serde_json::from_str(raw).ok())
                    .as_ref()
                    .and_then(counts),
            });
        }
    }
    Ok(sessions)
}

fn entries(dir: &Path) -> io::Result<Vec<PathBuf>> {
    match dir.symlink_metadata() {
        Ok(m) if m.is_dir() => dir
            .read_dir()?
            .map(|entry| entry.map(|e| e.path()))
            .collect(),
        Ok(_) => Ok(Vec::new()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

fn directories(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    for path in entries(dir)? {
        if path.symlink_metadata()?.is_dir() {
            dirs.push(path);
        }
    }
    dirs.sort();
    Ok(dirs)
}

#[derive(Default)]
struct Copies {
    session: Session,
    directories: Vec<PathBuf>,
}

pub(super) fn list(root: &Path) -> Vec<SessionFile> {
    let mut copies = HashMap::<String, Copies>::new();
    let mut missing_project = false;
    for project in directories(root).unwrap_or_default() {
        let Ok(dirs) = directories(&project.join("agent-transcripts")) else {
            missing_project = true;
            continue;
        };
        if dirs.is_empty() {
            continue;
        }
        let mut stores = Vec::new();
        let paths = directories(&project.join("sdk-agent-store"));
        let mut incomplete = paths.is_err();
        for store in paths.unwrap_or_default() {
            let path = store.join("index.db");
            match path.symlink_metadata() {
                Ok(m) if m.is_file() => match cached_index(&path) {
                    Ok(records) => stores.push(records),
                    Err(_) => incomplete = true,
                },
                Ok(_) => (),
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(_) => incomplete = true,
            }
        }
        for dir in dirs {
            let Some(id) = dir.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !id.strip_prefix("agent-").is_some_and(is_uuid) {
                continue;
            }
            let found = copies.entry(id.to_owned()).or_default();
            for records in &stores {
                if let Some(session) = records.get(id) {
                    found.session.merge(session.clone());
                }
            }
            found.session.incomplete |= incomplete;
            found.directories.push(dir);
        }
    }

    let mut files = Vec::new();
    for (id, found) in copies {
        let mut session = found.session;
        session.incomplete |= missing_project;
        let uuid = id.trim_start_matches("agent-").to_ascii_lowercase();
        session.reconcile();
        let children = Arc::new(Session {
            folder: session.folder.clone(),
            incomplete: session.incomplete,
            ..Session::default()
        });
        let session = Arc::new(session);
        for dir in found.directories {
            let mut add = |path, subagent, index: &Arc<Session>| {
                let recording = Recording {
                    session: uuid.clone(),
                    subagent,
                };
                files.extend(session_file(
                    path,
                    HistoryTool::GrokBuild,
                    recording,
                    Some(index.clone()),
                ));
            };
            add(dir.join(format!("{id}.jsonl")), None, &session);
            for path in entries(&dir.join("subagents")).unwrap_or_default() {
                if let Some(child) = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_suffix(".jsonl"))
                    && let Some(child) = identifier(&Value::from(child)).map(str::to_owned)
                {
                    add(path, Some(child), &children);
                }
            }
        }
    }
    files
}

pub(super) struct Transcript<'a> {
    session: &'a Session,
    recorded: RecordedCalls,
    unanswered: Vec<&'a Run>,
    started: bool,
    calls: u64,
}

impl<'a> Transcript<'a> {
    pub(super) fn new(session: &'a Session) -> rusqlite::Result<Self> {
        Ok(Self {
            session,
            recorded: RecordedCalls::read(session)?,
            unanswered: session
                .runs
                .iter()
                .filter(|run| run.result.is_some())
                .collect(),
            started: false,
            calls: 0,
        })
    }

    fn answer(&mut self, block: &str) -> Option<&'a str> {
        let answer = self
            .session
            .runs
            .iter()
            .filter_map(|run| run.result.as_deref())
            .filter(|result| {
                block
                    .strip_prefix(*result)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with("\n\n"))
            })
            .max_by_key(|result| result.len())?;

        if let Some(place) = self
            .unanswered
            .iter()
            .position(|run| run.result.as_deref() == Some(answer))
        {
            self.unanswered.remove(place);
        }
        Some(answer)
    }

    fn usage(&self, mut emit: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
        for run in &self.session.runs {
            let counts = run.counts.as_ref();
            emit(json!({
                "kind":"usage","at":run.finished.or(run.started),"turn":null,"model":run.model,
                "request":null,"last":null,"total":null,
                "response":{"message":run.id,"uncached":counts.map(|c|c.uncached),
                    "cached":counts.map(|c|c.cached),"cacheWrite":counts.map(|c|c.write),
                    "output":counts.map(|c|c.output),"reasoning":counts.and_then(|c|c.reasoning)}
            }))?;
        }
        Ok(())
    }

    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let Some(row) = row else {
            if self.started {
                emit(json!({"kind":"gap","at":null,"model":null,"turn":null}))?;
            }
            return Ok(());
        };
        let (Some(role @ ("user" | "assistant")), Some(blocks)) =
            (row["role"].as_str(), row["message"]["content"].as_array())
        else {
            return Ok(());
        };
        if !self.started {
            let mut header = json!({"kind":"session","body":self.session.folder.as_deref().unwrap_or_default(),
                "at":self.session.created,"model":null,"turn":null});
            if let Some(title) = &self.session.title {
                header["sourceTitle"] = json!(title);
            }
            emit(header)?;
            self.usage(&mut emit)?;
            self.started = true;
        }
        let mut send = |mut event: Value| {
            event["turn"] = Value::Null;
            event["at"] = Value::Null;
            event["model"] = Value::Null;
            emit(event)
        };
        let mut text = String::new();
        let mut results = Vec::new();
        for block in blocks {
            if block["type"] == "text"
                && let Some(body) = block["text"].as_str()
            {
                if role == "user" {
                    text.push_str(body);
                } else if let Some(answer) = self.answer(body) {
                    send(json!({"kind":"assistant","body":clean(answer)}))?;
                } else {
                    send(json!({"kind":"gap"}))?;
                }
                continue;
            }
            if !text.is_empty() {
                send(json!({"kind":"user","body":clean(&text)}))?;
                text.clear();
            }
            if block["type"] == "tool_use"
                && role == "assistant"
                && let Some(name) = identifier(&block["name"])
                && block["input"].is_object()
            {
                self.calls += 1;
                let call = format!("grok:{}", self.calls);

                if let Some(body) = self.recorded.claim(&call, &block["name"], &block["input"]) {
                    results.push(json!({"kind":"result","call":call,"body":body}));
                }
                send(
                    json!({"kind":"call","name":name,"call":call,"body":clean(&block["input"].to_string())}),
                )?;
            } else {
                send(json!({"kind":"gap"}))?;
            }
        }
        if !text.is_empty() {
            send(json!({"kind":"user","body":clean(&text)}))?;
        }
        results.into_iter().try_for_each(send)
    }

    pub(super) fn finish(
        self,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<RecordedCalls> {
        if self.started {
            for run in &self.unanswered {
                emit(json!({
                    "kind":"assistant","body":clean(run.result.as_deref().unwrap_or_default()),
                    "at":run.finished,"model":run.model,"turn":null
                }))?;
            }
            if let Some(at) = self.session.updated {
                emit(json!({"kind":"notice","at":at,"model":null,"turn":null}))?;
            }
        }
        Ok(self.recorded)
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;

    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn rereads_a_store_written_moments_ago_even_when_its_files_look_unchanged() {
        let home = Sandbox::new();
        let path = PathBuf::from(home.path("index.db"));
        let db = Connection::open(&path).unwrap();
        let titles = || -> Vec<_> {
            cached_index(&path)
                .unwrap()
                .values()
                .map(|session| session.title.clone().unwrap())
                .collect()
        };

        db.execute_batch(include_str!("../../tests/fixtures/grok-build.sql"))
            .unwrap();
        db.pragma_update(None, "journal_mode", "delete").unwrap();
        assert_eq!(titles(), ["Lemon harvest"]);

        let modified = path.metadata().unwrap().modified().unwrap();

        db.execute("update agents set name='Mango harvest'", [])
            .unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(titles(), ["Mango harvest"]);
    }
}
