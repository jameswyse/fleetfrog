use std::collections::HashMap;
use std::ffi::OsString;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use rusqlite::{Connection, ErrorCode, OpenFlags};
use serde_json::Value;

use super::long_rows::LongRow;

pub(super) const PAGE_MESSAGES: usize = 256;
pub(super) const PAGE_BYTES: usize = 4 * 1024 * 1024;

const LONG_DATA: usize = 8 * 1024 * 1024;

const SETTLED_AFTER: Duration = Duration::from_secs(60);

pub(super) fn open(path: &Path) -> rusqlite::Result<Connection> {
    open_with(path, OpenFlags::empty())
}

pub(super) fn open_immutable(path: &Path) -> rusqlite::Result<Connection> {
    let mut uri = url::Url::from_file_path(path)
        .map_err(|()| rusqlite::Error::InvalidPath(path.to_path_buf()))?;

    uri.set_query(Some("immutable=1"));
    open_with(Path::new(uri.as_str()), OpenFlags::SQLITE_OPEN_URI)
}

fn open_with(path: &Path, flags: OpenFlags) -> rusqlite::Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        flags
            | OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::ZERO)?;
    db.pragma_update(None, "trusted_schema", false)?;
    db.pragma_update(None, "query_only", true)?;
    Ok(db)
}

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
struct DatabaseState {
    database: Option<FileState>,
    write_ahead_log: Option<FileState>,
}

impl DatabaseState {
    fn read(database: &Path) -> Self {
        let mut write_ahead_log = OsString::from(database);

        write_ahead_log.push("-wal");

        Self {
            database: FileState::read(database),
            write_ahead_log: FileState::read(Path::new(&write_ahead_log)),
        }
    }

    fn is_settled(&self) -> bool {
        [&self.database, &self.write_ahead_log]
            .into_iter()
            .flatten()
            .all(FileState::is_settled)
    }
}

struct Reading<T> {
    settled: Option<DatabaseState>,
    contents: Arc<T>,
}

pub(super) struct LastReading<T> {
    pub contents: Option<Arc<T>>,
    pub is_current: bool,
}

pub(super) struct Readings<T>(Mutex<HashMap<PathBuf, Reading<T>>>);

impl<T> Default for Readings<T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

impl<T> Readings<T> {
    pub(super) fn read(
        &self,
        path: &Path,
        read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<Arc<T>> {
        let state = DatabaseState::read(path);

        if let Some(reading) = self.0.lock().unwrap().get(path)
            && reading.settled.as_ref() == Some(&state)
        {
            return Ok(reading.contents.clone());
        }

        let contents = Arc::new(read(&open(path)?)?);

        self.0.lock().unwrap().insert(
            path.to_path_buf(),
            Reading {
                settled: state.is_settled().then_some(state),
                contents: contents.clone(),
            },
        );
        Ok(contents)
    }

    pub(super) fn read_or_last(
        &self,
        path: &Path,
        read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> LastReading<T> {
        match self.read(path, read) {
            Ok(contents) => LastReading {
                contents: Some(contents),
                is_current: true,
            },
            Err(_) => LastReading {
                contents: self
                    .0
                    .lock()
                    .unwrap()
                    .get(path)
                    .map(|reading| reading.contents.clone()),
                is_current: false,
            },
        }
    }
}

pub(super) fn is_busy(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

pub(super) fn texts(db: &Connection, query: &str, about: &str) -> rusqlite::Result<Vec<String>> {
    let found: Vec<Option<String>> = db
        .prepare(query)?
        .query_map([about], |row| {
            Ok(row.get_ref(0)?.as_str().ok().map(str::to_owned))
        })?
        .collect::<rusqlite::Result<_>>()?;

    Ok(found.into_iter().flatten().collect())
}

pub(super) fn failure(error: rusqlite::Error) -> io::Error {
    if is_busy(&error) {
        io::ErrorKind::ResourceBusy.into()
    } else {
        io::ErrorKind::InvalidData.into()
    }
}

pub(super) fn decode(data: &[u8]) -> Value {
    if data.len() <= LONG_DATA {
        return serde_json::from_slice(data).unwrap_or_default();
    }

    let mut long = LongRow::default();

    long.push(data);
    long.finish()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}
