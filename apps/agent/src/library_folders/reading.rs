use std::fs::File;
use std::io;
use std::os::unix::fs::{FileExt, MetadataExt};

use base64::Engine;
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, statat};
use serde::{Deserialize, Serialize};

use crate::time::Utc;
use crate::transfer::{self, access::Root};

pub const PIECE_BYTES: usize = 256 * 1024;
const PAGE_ENTRIES: usize = 500;
const MOST_ENTRIES: usize = 20_000;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    NotAllowed,
    NotShared,
    Missing,
    Unreadable,
    TooMany,
    Changed,
    Busy,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub size: Option<u64>,
    pub modified: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Page {
    pub entries: Vec<Entry>,
    pub next: Option<usize>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Piece {
    pub bytes: String,
    pub size: u64,
    pub modified: String,
    pub stamp: String,
}

pub fn left_out(name: &str) -> bool {
    name.starts_with('.')
        || transfer::unsafe_name(name)
        || transfer::access::secret(name)
        || transfer::access::key_file(name)
}

fn problem(error: &io::Error) -> Problem {
    match error.kind() {
        io::ErrorKind::PermissionDenied | io::ErrorKind::TimedOut => Problem::Unreadable,
        _ => Problem::Missing,
    }
}

fn modified(seconds: impl TryInto<i64>, nanoseconds: impl TryInto<i64>) -> String {
    let seconds = seconds.try_into().unwrap_or_default();
    let nanoseconds = nanoseconds.try_into().unwrap_or_default();
    Utc::from_millis(seconds * 1000 + nanoseconds / 1_000_000).format_iso()
}

struct Opened {
    folder: File,
    device: u64,
}

fn subfolder(parent: &Opened, name: &str) -> Result<Opened, Problem> {
    if left_out(name) || transfer::build_folder(&parent.folder, name) {
        return Err(Problem::Missing);
    }
    let folder: File = openat(
        &parent.folder,
        name,
        OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|error| problem(&error.into()))?
    .into();
    let device = folder.metadata().map_err(|error| problem(&error))?.dev();
    if device != parent.device || transfer::settings_folder(&folder).unwrap_or(true) {
        return Err(Problem::Missing);
    }
    Ok(Opened { folder, device })
}

fn open_folder(root: &Root, path: &str) -> Result<Opened, Problem> {
    let folder = root.open().map_err(|_| Problem::Missing)?;
    let device = folder.metadata().map_err(|error| problem(&error))?.dev();
    path.split('/')
        .filter(|part| !part.is_empty())
        .try_fold(Opened { folder, device }, |parent, part| {
            subfolder(&parent, part)
        })
}

fn listed(parent: &Opened, name: &str) -> Option<Entry> {
    if left_out(name) {
        return None;
    }
    let found = statat(&parent.folder, name, AtFlags::SYMLINK_NOFOLLOW).ok()?;
    let size = match FileType::from_raw_mode(found.st_mode) {
        FileType::RegularFile => Some(u64::try_from(found.st_size).ok()?),
        FileType::Directory => {
            subfolder(parent, name).ok()?;
            None
        }
        _ => return None,
    };
    Some(Entry {
        name: name.to_owned(),
        size,
        modified: modified(found.st_mtime, found.st_mtime_nsec),
    })
}

pub fn list(root: &Root, path: &str, after: usize) -> Result<Page, Problem> {
    let parent = open_folder(root, path)?;
    let mut entries = Vec::new();
    for entry in Dir::read_from(&parent.folder).map_err(|error| problem(&error.into()))? {
        let entry = entry.map_err(|error| problem(&error.into()))?;
        let Ok(name) = entry.file_name().to_str() else {
            continue;
        };
        if let Some(entry) = listed(&parent, name) {
            if entries.len() == MOST_ENTRIES {
                return Err(Problem::TooMany);
            }
            entries.push(entry);
        }
    }
    entries.sort_by_cached_key(|entry| {
        (
            entry.size.is_some(),
            entry.name.to_lowercase(),
            entry.name.clone(),
        )
    });
    let next = (entries.len() > after + PAGE_ENTRIES).then_some(after + PAGE_ENTRIES);
    Ok(Page {
        entries: entries.into_iter().skip(after).take(PAGE_ENTRIES).collect(),
        next,
    })
}

fn stamp(file: &File, device: u64) -> Result<(String, u64, String), Problem> {
    let found = file.metadata().map_err(|error| problem(&error))?;
    if !found.is_file() || found.dev() != device {
        return Err(Problem::Missing);
    }
    Ok((
        format!(
            "{}-{}-{}-{}-{}-{}",
            found.ino(),
            found.len(),
            found.mtime(),
            found.mtime_nsec(),
            found.ctime(),
            found.ctime_nsec()
        ),
        found.len(),
        modified(found.mtime(), found.mtime_nsec()),
    ))
}

pub fn read(
    root: &Root,
    path: &str,
    offset: u64,
    expected: Option<&str>,
) -> Result<Piece, Problem> {
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    let parent = open_folder(root, folder)?;
    if left_out(name) {
        return Err(Problem::Missing);
    }
    let file: File = openat(
        &parent.folder,
        name,
        OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|error| problem(&error.into()))?
    .into();
    let (before, size, modified) = stamp(&file, parent.device)?;
    if expected.is_some_and(|expected| expected != before) {
        return Err(Problem::Changed);
    }
    let mut piece = vec![0; PIECE_BYTES];
    let mut filled = 0;
    while filled < piece.len() {
        match file
            .read_at(&mut piece[filled..], offset + filled as u64)
            .map_err(|error| problem(&error))?
        {
            0 => break,
            read => filled += read,
        }
    }
    piece.truncate(filled);
    if stamp(&file, parent.device)?.0 != before {
        return Err(Problem::Changed);
    }
    Ok(Piece {
        bytes: base64::engine::general_purpose::STANDARD.encode(piece),
        size,
        modified,
        stamp: before,
    })
}
