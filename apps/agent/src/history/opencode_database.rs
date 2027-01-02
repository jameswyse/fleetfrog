use std::collections::{BTreeSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use rusqlite::{Connection, Row, Statement, params};
use serde_json::{Value, json};

use super::sources::{ACTIVE_FOR, Listing, SessionFile, SessionKey, Source, hashed_key};
use super::sqlite::{self, PAGE_BYTES, PAGE_MESSAGES, Readings, decode, failure};
use crate::paths;
use crate::protocol::{HistoryTool, Recording};
use crate::sha256_hex;
use crate::time::Utc;

const SESSIONS: &str = "
    select s.id, s.parent_id, s.fork_session_id, s.directory, s.title, s.version,
           s.time_updated, e.seq + 1,
           (select m.time_created from session_message m
             where m.session_id = s.id order by m.seq desc limit 1)
      from session_v2 s join event_sequence e on e.aggregate_id = s.id
     where ?1 is null or s.id = ?1";

const MESSAGES: &str = "
    select m.seq, m.id, m.type,
           case when m.type in ('user', 'assistant', 'synthetic', 'skill', 'compaction', 'idle')
                then m.data end,
           exists(select 1 from session_v2 s
                    join session_message original
                      on original.session_id = s.fork_session_id and original.seq = m.seq
                   where s.id = m.session_id and m.time_created < s.time_created)
      from session_message m
     where m.session_id = ?1 and m.seq >= ?2 and m.seq < ?3 order by m.seq";

const PARTS: &str = "
    select data from session_part
     where message_id = ?1 and type in ('text', 'tool') order by ordinal";

const HAS_PARTS: &str =
    "select exists(select 1 from sqlite_schema where type = 'table' and name = 'session_part')";

const LAST_STEP: &str = "
    select max(seq) from session_message
     where session_id = ?1 and type in ('assistant', 'compaction', 'idle')";

const CALLS: &str = "
    select call.value as call
      from session_message m,
           json_each(case when json_valid(m.data) then m.data else '{}' end, '$.content') call
     where m.session_id = ?1 and m.type = 'assistant' and instr(m.data, '\"workdir\"')
       and call.type = 'object'";

const CALLS_IN_PARTS: &str = "
    select p.data as call
      from session_message m join session_part p on p.message_id = m.id
     where m.session_id = ?1 and p.type = 'tool' and instr(p.data, '\"workdir\"')
       and json_valid(p.data)";

const MESSAGES_BEFORE: &str =
    "select count(*) from session_message where session_id = ?1 and seq < ?2";

#[derive(Debug)]
pub(super) struct Session {
    database: PathBuf,
    id: String,
    pub parent: Option<String>,
    pub forked_from: Option<String>,
    pub folder: String,
    pub title: Option<String>,
    version: String,
    size: u64,
    changed: i64,
}

fn session(database: &Path, row: &Row) -> rusqlite::Result<Session> {
    let updated: i64 = row.get(6)?;
    let last_message: Option<i64> = row.get(8)?;

    Ok(Session {
        database: database.to_path_buf(),
        id: row.get(0)?,
        parent: row.get(1)?,
        forked_from: row.get(2)?,
        folder: row.get(3)?,
        title: row.get(4)?,
        version: row.get(5)?,
        size: row.get(7)?,
        changed: last_message.map_or(updated, |last| last.max(updated)),
    })
}

fn sessions(
    db: &Connection,
    path: &Path,
    only: Option<&str>,
) -> rusqlite::Result<Vec<Arc<Session>>> {
    db.prepare(SESSIONS)?
        .query_map([only], |row| session(path, row).map(Arc::new))?
        .collect()
}

pub(super) fn session_key(id: &str) -> String {
    hashed_key(&format!("fleetfrog:opencode:{id}"))
}

fn command_folders_in(calls: &str) -> String {
    format!(
        "with calls as ({calls})
         select call ->> '$.state.input.workdir' from calls
         union
         select nested.value ->> '$.input.workdir'
           from calls, json_each(calls.call, '$.state.metadata.toolCalls') nested
          where nested.type = 'object'"
    )
}

impl Session {
    pub(super) fn reread(&self) -> io::Result<Arc<Self>> {
        sqlite::open(&self.database)
            .and_then(|db| sessions(&db, &self.database, Some(&self.id)))
            .map_err(failure)?
            .pop()
            .ok_or_else(|| io::ErrorKind::NotFound.into())
    }

    fn file(self: &Arc<Self>) -> Option<SessionFile> {
        let now = Utc::now().millis();
        let active_for = ACTIVE_FOR.as_millis() as i64;

        Some(SessionFile {
            path: format!("{}#{}", self.database.to_str()?, self.id),
            key: SessionKey {
                tool: HistoryTool::Opencode,
                recording: Recording {
                    session: session_key(&self.id),
                    subagent: None,
                },
            },
            size: self.size,
            modified: self.changed.saturating_mul(1_000_000),
            changed: None,
            screened: None,
            inode: 0,
            active: now.saturating_sub(self.changed) < active_for,
            source: Source::Opencode(self.clone()),
        })
    }

    pub(super) fn command_folders(&self) -> io::Result<Vec<String>> {
        let read = || {
            let db = sqlite::open(&self.database)?;
            let mut folders = sqlite::texts(&db, &command_folders_in(CALLS), &self.id)?;

            if db.query_row(HAS_PARTS, [], |row| row.get(0))? {
                folders.extend(sqlite::texts(
                    &db,
                    &command_folders_in(CALLS_IN_PARTS),
                    &self.id,
                )?);
            }

            Ok(folders)
        };

        read().map_err(failure)
    }

    pub(super) fn messages_before(&self, end: u64) -> io::Result<u64> {
        sqlite::open(&self.database)
            .and_then(|db| db.query_row(MESSAGES_BEFORE, params![self.id, end], |row| row.get(0)))
            .map_err(failure)
    }

    pub(super) fn last_message(&self, end: u64) -> io::Result<String> {
        let mut messages = Messages::open(self, end.saturating_sub(1), Some(end), false)?;

        Ok(messages
            .next()?
            .map(|message| digest(&message.row))
            .unwrap_or_default())
    }
}

pub(super) fn digest(message: &Value) -> String {
    sha256_hex(message.to_string().as_bytes())
}

pub(super) fn data_folders() -> impl Iterator<Item = PathBuf> {
    let configured = std::env::var_os("XDG_DATA_HOME")
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from);

    configured
        .into_iter()
        .chain([PathBuf::from(paths::home()).join(".local/share")])
        .map(|folder| folder.join("opencode"))
}

fn databases() -> BTreeSet<PathBuf> {
    let configured = std::env::var_os("OPENCODE_DB")
        .filter(|path| !path.is_empty() && path != ":memory:")
        .and_then(|path| Some(data_folders().next()?.join(path)));

    configured
        .into_iter()
        .chain(data_folders().map(|folder| folder.join("opencode.db")))
        .filter_map(|path| path.canonicalize().ok())
        .filter(|path| path.is_file())
        .collect()
}

pub(super) fn sessions_in(database: &Path) -> Listing {
    static SESSIONS: LazyLock<Readings<Vec<Arc<Session>>>> = LazyLock::new(Readings::default);

    let last = SESSIONS.read_or_last(database, |db| sessions(db, database, None));

    Listing {
        files: last
            .contents
            .iter()
            .flat_map(|sessions| sessions.iter().filter_map(Session::file))
            .collect(),
        out_of_date: (!last.is_current)
            .then_some(HistoryTool::Opencode)
            .into_iter()
            .collect(),
        ..Listing::default()
    }
}

pub(super) fn list() -> Listing {
    databases()
        .iter()
        .map(|database| sessions_in(database))
        .collect()
}

pub(super) struct Message {
    pub seq: u64,
    pub row: Value,
}

pub(super) struct Messages<'a> {
    db: Connection,
    session: &'a Session,
    next: u64,
    until: i64,
    has_parts: bool,
    waits_for_last_step: bool,
    page: VecDeque<Message>,
    is_finished: bool,
}

fn is_unfinished(message: &Value) -> bool {
    let data = &message["data"];

    match message["type"].as_str() {
        Some("assistant") => data["time"]["completed"].is_null(),
        Some("compaction") => data["status"] == "running",
        _ => false,
    }
}

impl<'a> Messages<'a> {
    pub(super) fn open(
        session: &'a Session,
        from: u64,
        until: Option<u64>,
        waits_for_last_step: bool,
    ) -> io::Result<Self> {
        let db = sqlite::open(&session.database).map_err(failure)?;
        let has_parts = db
            .query_row(HAS_PARTS, [], |row| row.get(0))
            .map_err(failure)?;

        Ok(Self {
            db,
            session,
            next: from,
            until: until.map_or(i64::MAX, |until| until as i64),
            has_parts,
            waits_for_last_step,
            page: VecDeque::new(),
            is_finished: false,
        })
    }

    pub(super) fn next(&mut self) -> io::Result<Option<Message>> {
        if self.page.is_empty() && !self.is_finished {
            self.read_page().map_err(failure)?;
        }

        Ok(self.page.pop_front())
    }

    fn read_page(&mut self) -> rusqlite::Result<()> {
        let snapshot = self.db.unchecked_transaction()?;
        let id = &self.session.id;
        let last_step: Option<u64> = snapshot
            .prepare(LAST_STEP)?
            .query_one([id], |row| row.get(0))?;
        let mut parts = if self.has_parts {
            Some(snapshot.prepare(PARTS)?)
        } else {
            None
        };
        let mut messages = snapshot.prepare(MESSAGES)?;
        let mut rows = messages.query(params![id, self.next, self.until])?;
        let mut bytes = 0;

        while let Some(row) = rows.next()? {
            let (message, read) = message(self.session, row, parts.as_mut())?;

            if self.waits_for_last_step
                && Some(message.seq) == last_step
                && is_unfinished(&message.row)
            {
                break;
            }

            self.next = message.seq + 1;
            self.page.push_back(message);
            bytes += read;

            if self.page.len() == PAGE_MESSAGES || bytes >= PAGE_BYTES {
                return Ok(());
            }
        }

        self.is_finished = true;
        Ok(())
    }
}

fn message(
    session: &Session,
    row: &Row,
    parts: Option<&mut Statement>,
) -> rusqlite::Result<(Message, usize)> {
    let id: String = row.get(1)?;
    let kind: String = row.get(2)?;
    let data = row.get_ref(3)?.as_str_or_null()?.unwrap_or_default();
    let mut bytes = data.len();
    let mut data = decode(data.as_bytes());

    if let Some(parts) = parts.filter(|_| kind == "assistant" && data.is_object()) {
        let mut content = Vec::new();
        let mut rows = parts.query([&id])?;

        while let Some(row) = rows.next()? {
            let part = row.get_ref(0)?.as_str()?;

            bytes += part.len();
            content.push(decode(part.as_bytes()));
        }
        if let Some(inline) = data["content"].as_array_mut() {
            content.append(inline);
        }
        data["content"] = Value::Array(content);
    }

    let message = Message {
        seq: row.get(0)?,
        row: json!({
            "type":kind,
            "id":id,
            "version":session.version,
            "countsInOriginal":row.get::<_, bool>(4)?,
            "data":data
        }),
    };

    Ok((message, bytes))
}

#[cfg(test)]
pub(super) fn example(home: &crate::test_support::Sandbox) -> SessionFile {
    let database = PathBuf::from(home.path("opencode.db"));
    let original = session_key("ses_d56ce50b2ffeZANtbP2PZuEaa9");

    Connection::open(&database)
        .unwrap()
        .execute_batch(include_str!("../../tests/fixtures/activity/opencode.sql"))
        .unwrap();
    sessions_in(&database)
        .files
        .into_iter()
        .find(|file| file.key.recording.session == original)
        .unwrap()
}
