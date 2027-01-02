use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use super::sources::{ACTIVE_FOR, Listing, SessionFile, SessionKey, Source, hashed_key};
use super::sqlite::{self, Readings};
use crate::protocol::{HistoryOrigin, HistoryTool, Recording};
use crate::time::Utc;
use crate::{paths, sha256_hex};

const SESSIONS: &str = "
    select id, parent_id, task_type, directory, case when title_source <> 'default' then title end,
           time_created, version, time_updated,
           coalesce((select max(sequence) from message where session_id = s.id), 0),
           case when time_updated >= ?1 then
             2 * ((select count(*) from model_usage where session_id = s.id) +
                  (select count(completed_at) from turn_usage where session_id = s.id)) + 1
           else 2 * coalesce((select max(rowid) from model_usage
                               where session_id = s.id and turn_id is null), 0) end
      from session s where (?2 is null or id = ?2) and time_deleted is null
       and (exists(select 1 from message where session_id = s.id)
         or exists(select 1 from model_usage where session_id = s.id))";

const WORKING_FOLDERS: &str = "
    select distinct data ->> '$.path.cwd' from message
     where session_id = ?1 and json_valid(data)";

const MESSAGES: &str = "
    select id from message where session_id = ?1
     order by sequence is null, sequence, time_created, rowid";

const MESSAGE: &str = "
    select case when json_valid(data) then case
      when data ->> 'visibility' = 'model-only' or
        (data ->> '$.semantics.transcriptVisibility' = 'hidden'
         and data ->> '$.semantics.kind' is not 'compact_summary')
      then json_object('role','hidden')
      else json_object(
        'role', data -> 'role', 'time', data -> 'time', 'synthetic', data -> 'synthetic',
        'source', data -> 'source', 'delivery', data -> '$.metadata.turnSteerDelivery',
        'kind', data -> '$.semantics.kind', 'summary', data ->> 'summary' is 1,
        'modelId', data -> 'modelId', 'providerId', data -> 'providerId',
        'mode', data -> 'mode', 'reasoningLevel', data -> 'reasoningLevel',
        'tokens', data -> 'tokens', 'finish', data -> 'finish', 'error', data -> 'error')
        end end from message where id = ?1 and session_id = ?2";

const PARTS: &str = "
    select case when json_valid(data) then case data ->> 'type'
        when 'text' then json_object('type', 'text', 'text', data -> 'text',
            'synthetic', data -> 'synthetic', 'ignored', data -> 'ignored',
            'blockIndex', data -> 'blockIndex', 'time', data -> 'time')
        when 'reasoning' then json_object('type', 'reasoning', 'blockIndex', data -> 'blockIndex')
        when 'compaction' then json_object('type', 'compaction', 'trigger', data -> 'trigger')
        when 'tool' then case when data ->> '$.state.input.source' is not 'browser_turn_end'
            then json_object('type', 'tool', 'blockIndex', data -> 'blockIndex',
                'tool', data -> 'tool',
                'child', data -> '$.metadata.childSessionId', 'background', data -> '$.metadata.background',
                'status', data -> '$.state.status', 'time', data -> '$.state.time',
                'input', data -> '$.state.input', 'output', data -> '$.state.output',
                'error', data -> '$.state.error', 'failed', data -> '$.state.metadata.providerIsError',
                'truncated', data -> '$.state.metadata.serialization.truncated',
                'display', data -> '$.state.metadata.display') end
        end end
      from part where message_id = ?1 and session_id = ?2
       and (not ?3 or (json_valid(data) and data ->> 'type' = 'compaction'))
     order by sequence is null, sequence, time_created, id";

const EXTRA_USAGE: &str = "
    select u.id, u.provider_id, u.model_id, u.started_at, u.input_tokens, u.output_tokens, u.reasoning_tokens,
           u.cache_read_input_tokens, u.cache_creation_input_tokens,
           coalesce(u.provider_total_tokens, u.computed_total_tokens)
      from model_usage u
     where u.session_id = ?1
       and (u.input_tokens > 0 or u.output_tokens > 0
            or u.cache_read_input_tokens > 0 or u.cache_creation_input_tokens > 0)
       and not exists (
         select 1 from message m
          where m.id = u.assistant_message_id and m.session_id = u.session_id
            and case when json_valid(m.data) then
              m.data ->> '$.tokens.input' > 0 or m.data ->> '$.tokens.output' > 0 end)
     order by u.started_at, u.id";

const TURNS: &str = "
    select user_message_id, status, completed_at, error_type from turn_usage
     where session_id = ?1 and user_message_id is not null and completed_at is not null";

const EFFORTS: &str = "
    select assistant_message_id, variant from model_usage
     where session_id = ?1 and assistant_message_id is not null and variant is not null
     order by started_at, id";

#[derive(Debug)]
pub(super) struct Session {
    database: PathBuf,
    id: String,
    pub origin: HistoryOrigin,
    pub title: Option<String>,
    pub version: String,
    pub created: i64,
    updated: i64,
    sequence: u64,
    usage_revision: u64,
}

pub(super) fn session_key(id: &str) -> String {
    hashed_key(&format!("fleetfrog:zcode:{id}"))
}

fn sessions(
    db: &Connection,
    database: &Path,
    only: Option<&str>,
) -> rusqlite::Result<Vec<Arc<Session>>> {
    let active_since = Utc::now().millis() - ACTIVE_FOR.as_millis() as i64;
    db.prepare(SESSIONS)?
        .query_map(params![active_since, only], |row| {
            let parent = row.get::<_, Option<String>>(1)?.as_deref().map(session_key);
            let fork = row.get_ref(2)?.as_str()? == "fork";
            let folder = row.get::<_, String>(3)?;
            Ok(Arc::new(Session {
                database: database.to_owned(),
                id: row.get(0)?,
                origin: HistoryOrigin {
                    folder: super::origin::folder(&json!(folder)),
                    repository: None,
                    parent: if fork { None } else { parent.clone() },
                    forked_from: if fork { parent } else { None },
                },
                title: row.get(4)?,
                created: row.get(5)?,
                version: row.get(6)?,
                updated: row.get(7)?,
                sequence: row.get(8)?,
                usage_revision: row.get(9)?,
            }))
        })?
        .collect()
}

impl Session {
    pub(super) fn command_folders(&self) -> io::Result<Vec<String>> {
        sqlite::open(&self.database)
            .and_then(|db| sqlite::texts(&db, WORKING_FOLDERS, &self.id))
            .map_err(sqlite::failure)
    }

    pub(super) fn reread(&self) -> io::Result<Arc<Self>> {
        sqlite::open(&self.database)
            .and_then(|db| sessions(&db, &self.database, Some(&self.id)))
            .map_err(sqlite::failure)?
            .pop()
            .ok_or_else(|| io::ErrorKind::NotFound.into())
    }
}

fn sessions_in(database: &Path) -> Listing {
    static SESSIONS: LazyLock<Readings<Vec<Arc<Session>>>> = LazyLock::new(Readings::default);
    let now = Utc::now().millis();
    let last = SESSIONS.read_or_last(database, |db| sessions(db, database, None));
    let files = last
        .contents
        .iter()
        .flat_map(|sessions| sessions.iter())
        .map(|session| {
            let key = session_key(&session.id);
            SessionFile {
                path: format!("{}#{key}", database.display()),
                key: SessionKey {
                    tool: HistoryTool::Zcode,
                    recording: Recording {
                        session: key,
                        subagent: None,
                    },
                },
                size: session.sequence + 1,
                modified: session.updated.saturating_mul(1_000_000),
                changed: None,
                screened: None,
                inode: session.usage_revision,
                active: now.saturating_sub(session.updated) < ACTIVE_FOR.as_millis() as i64,
                source: Source::Zcode(session.clone()),
            }
        })
        .collect();

    Listing {
        files,
        out_of_date: (!last.is_current)
            .then_some(HistoryTool::Zcode)
            .into_iter()
            .collect(),
        ..Listing::default()
    }
}

pub(super) fn list() -> Listing {
    let home = paths::home();
    let configured = ["ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB"]
        .into_iter()
        .filter_map(paths::env)
        .filter(|path| !path.is_empty() && path != ":memory:")
        .map(|path| PathBuf::from(paths::expand_home(&path, &home)));
    let databases: BTreeSet<_> = configured
        .chain([PathBuf::from(&home).join(".zcode/cli/db/db.sqlite")])
        .filter(|path| path.is_file())
        .collect();
    databases.iter().map(|path| sessions_in(path)).collect()
}

pub(super) struct Messages<'a> {
    db: Connection,
    session: &'a Session,
    ids: VecDeque<String>,
    page: VecDeque<Value>,
    efforts: HashMap<String, String>,
    turns: HashMap<String, Value>,
    wait: bool,
}

fn extra_usage(db: &Connection, id: &str) -> rusqlite::Result<VecDeque<Value>> {
    db.prepare(EXTRA_USAGE)?
        .query_map([id], |row| {
            let count = |i| row.get::<_, i64>(i);
            Ok(json!({
                "role": "background", "id": row.get::<_,String>(0)?,
                "providerId": row.get::<_,String>(1)?, "modelId": row.get::<_,String>(2)?,
                "time": {"created": count(3)?}, "storedTotal": count(9)?,
                "tokens": {
                    "input": count(4)?, "output": count(5)?, "reasoning": count(6)?,
                    "cache": {"read": count(7)?, "write": count(8)?}
                }
            }))
        })?
        .collect()
}

impl<'a> Messages<'a> {
    pub(super) fn open(session: &'a Session, offset: u64, wait: bool) -> io::Result<Self> {
        Self::load(session, offset as usize, wait).map_err(sqlite::failure)
    }

    fn load(session: &'a Session, skip: usize, wait: bool) -> rusqlite::Result<Self> {
        let db = sqlite::open(&session.database)?;
        let snapshot = db.unchecked_transaction()?;
        let id = &session.id;
        let mut page = extra_usage(&snapshot, id)?;
        let efforts = snapshot
            .prepare(EFFORTS)?
            .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let turns = snapshot
            .prepare(TURNS)?
            .query_map([id], |row| {
                Ok((
                    row.get(0)?,
                    json!({
                        "status":row.get::<_,String>(1)?, "completed":row.get::<_,i64>(2)?,
                        "error":row.get::<_,Option<String>>(3)?
                    }),
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut ids = snapshot
            .prepare(MESSAGES)?
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<VecDeque<String>>>()?;
        drop(snapshot);
        ids.drain(..skip.saturating_sub(page.len()).min(ids.len()));
        page.drain(..skip.min(page.len()));
        Ok(Self {
            db,
            session,
            ids,
            page,
            efforts,
            turns,
            wait,
        })
    }

    pub(super) fn next(&mut self) -> io::Result<Option<Value>> {
        if self.page.is_empty() && !self.ids.is_empty() {
            self.read_page().map_err(sqlite::failure)?;
        }
        Ok(self.page.pop_front())
    }

    fn read_page(&mut self) -> rusqlite::Result<()> {
        let snapshot = self.db.unchecked_transaction()?;
        let mut messages = snapshot.prepare(MESSAGE)?;
        let mut parts = snapshot.prepare(PARTS)?;
        let mut bytes = 0;
        while let Some(id) = self.ids.pop_front() {
            let mut row = messages.query_one(params![id, self.session.id], |row| {
                let data = row.get_ref(0)?.as_str_or_null()?.unwrap_or_default();
                bytes += data.len();
                Ok(sqlite::decode(data.as_bytes()))
            })?;
            if row.is_object() && row["role"] != "hidden" {
                let mut content = Vec::new();
                let mut rows =
                    parts.query(params![id, self.session.id, super::zcode::compaction(&row)])?;
                while let Some(part) = rows.next()? {
                    if let Some(data) = part.get_ref(0)?.as_str_or_null()? {
                        bytes += data.len();
                        content.push(sqlite::decode(data.as_bytes()));
                    }
                }
                if row["role"] == "assistant"
                    && content.iter().all(|part| part["blockIndex"].is_u64())
                {
                    content.sort_by_key(|part| part["blockIndex"].as_u64());
                }
                for (index, tool) in content
                    .iter_mut()
                    .filter(|p| p["type"] == "tool")
                    .enumerate()
                {
                    let identity = json!([
                        row["time"]["created"],
                        tool["time"]["start"],
                        tool["tool"],
                        index
                    ]);
                    tool["callID"] = json!(sha256_hex(identity.to_string().as_bytes()));
                }
                if let Some(turn) = self.turns.remove(&id) {
                    row["turn"] = turn;
                }
                if let Some(effort) = self.efforts.remove(&id) {
                    row["reasoningLevel"] = Value::String(effort);
                }
                row["parts"] = Value::Array(content);
                row["id"] = json!(id);
                row["version"] = json!(self.session.version);
            }
            if self.wait
                && self.ids.is_empty()
                && row["role"] == "assistant"
                && (row["time"]["completed"].is_null()
                    || super::zcode::tools(&row)
                        .any(|part| matches!(part["status"].as_str(), Some("pending" | "running"))))
            {
                break;
            }
            self.page.push_back(row);
            if self.page.len() == sqlite::PAGE_MESSAGES || bytes >= sqlite::PAGE_BYTES {
                break;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(super) fn example(home: &crate::test_support::Sandbox) -> SessionFile {
    let database = PathBuf::from(home.path("zcode.db"));
    Connection::open(&database)
        .unwrap()
        .execute_batch(include_str!("../../tests/fixtures/activity/zcode.sql"))
        .unwrap();
    sessions_in(&database)
        .files
        .into_iter()
        .find(|file| file.key.recording.session == session_key("orchard"))
        .unwrap()
}
