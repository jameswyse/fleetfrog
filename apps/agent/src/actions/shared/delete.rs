use std::fs::{File, TryLockError};
use std::io::{self, Read, Seek};

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, renameat, statat, unlinkat};
use rustix::io::Errno;

use super::{OFFLINE, Record, share};
use crate::config;
use crate::protocol::{ActionOutcome, ActionResult, failed, succeeded};

const PUBLISHED: &str = "archive.json";
const DELETING: &str = ".fleetfrog-deleting-";
const PAYLOAD: [&str; 2] = ["files.tar", "history.bundle"];
const CHANGED: &str = "The saved copy changed. Check its folder on the share and try again.";
const DIRECTORY: OFlags = OFlags::DIRECTORY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

fn regular(folder: &File, name: &str) -> io::Result<bool> {
    match statat(folder, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile => Ok(true),
        Ok(_) => Err(io::Error::other(CHANGED)),
        Err(Errno::NOENT) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

struct Deletion {
    root: File,
    folder: File,
    manifest: File,
    name: String,
}

fn check_marker(root: &File, share: &str) -> io::Result<()> {
    let mut contents = String::new();
    let marker_file = File::from(openat(
        root,
        ".fleetfrog-archive",
        OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?);
    marker_file.take(65).read_to_string(&mut contents)?;
    if contents.len() >= 65 || contents.trim() != share {
        return Err(io::Error::other(OFFLINE));
    }
    Ok(())
}

fn same_file(parent: &File, name: &str, file: &File) -> io::Result<()> {
    let stat = statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    let opened = rustix::fs::fstat(file)?;
    if (stat.st_dev, stat.st_ino) != (opened.st_dev, opened.st_ino) {
        return Err(io::Error::other(CHANGED));
    }
    Ok(())
}

fn require_lock(result: Result<(), TryLockError>) -> io::Result<()> {
    match result {
        Ok(()) => Ok(()),
        Err(TryLockError::WouldBlock) => Err(io::Error::other(
            "Another machine is using this copy. Try again when it finishes.",
        )),
        Err(TryLockError::Error(_)) => Err(io::Error::other(
            "Couldn't delete this copy because file locks aren't available on this share. Enable file locking, or try again from a machine that supports it.",
        )),
    }
}

fn prepare(home: &str, record: &Record) -> io::Result<Option<Deletion>> {
    let (path, marker) = share(home)?;
    if marker != record.share || !config::is_uuid(&record.id) {
        return Err(io::Error::other(OFFLINE));
    }
    let root = File::from(openat(rustix::fs::CWD, &path, DIRECTORY, Mode::empty())?);
    check_marker(&root, &record.share)?;
    let folder = match openat(&root, record.id.as_str(), DIRECTORY, Mode::empty()) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let files = regular(&folder, PAYLOAD[0])?;
    let bundle = regular(&folder, PAYLOAD[1])?;
    let name = if regular(&folder, PUBLISHED)? {
        PUBLISHED.to_owned()
    } else {
        let mut found = None;
        for entry in Dir::read_from(&folder)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if name.strip_prefix(DELETING).is_some_and(config::is_uuid) {
                if found.is_some() || !regular(&folder, name)? {
                    return Err(io::Error::other(CHANGED));
                }
                found = Some(name.to_owned());
            }
        }
        match found {
            Some(name) => name,
            None if !files && !bundle => return Ok(None),
            None => return Err(io::Error::other(CHANGED)),
        }
    };
    let manifest = File::from(openat(
        &folder,
        name.as_str(),
        OFlags::RDWR | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?);
    require_lock(manifest.try_lock())?;
    let plan = Deletion {
        root,
        folder,
        manifest,
        name,
    };
    plan.verify(record)?;
    Ok(Some(plan))
}

impl Deletion {
    fn verify(&self, record: &Record) -> io::Result<()> {
        (&self.manifest).rewind()?;
        let expected = serde_json::to_vec(record)?;
        let mut bytes = Vec::new();
        (&self.manifest)
            .take(expected.len() as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes != expected {
            return Err(io::Error::other(CHANGED));
        }
        Ok(())
    }

    fn finish(self, record: &Record) -> io::Result<()> {
        let folder = &self.folder;
        check_marker(&self.root, &record.share)?;
        same_file(&self.root, &record.id, folder)?;
        same_file(folder, &self.name, &self.manifest)?;
        self.verify(record)?;
        for name in PAYLOAD {
            regular(folder, name)?;
        }
        let withdrawn = if self.name == PUBLISHED {
            let name = format!("{DELETING}{}", super::random_uuid());
            renameat(folder, PUBLISHED, folder, name.as_str())?;
            name
        } else {
            self.name
        };
        same_file(folder, &withdrawn, &self.manifest)?;
        for name in PAYLOAD {
            if regular(folder, name)? {
                unlinkat(folder, name, AtFlags::empty())?;
            }
        }
        same_file(folder, &withdrawn, &self.manifest)?;
        drop(self.manifest);
        unlinkat(folder, withdrawn.as_str(), AtFlags::empty())?;
        let _ = unlinkat(&self.root, record.id.as_str(), AtFlags::REMOVEDIR);
        Ok(())
    }
}

pub async fn delete(
    home: String,
    record: Record,
    begin: impl AsyncFnOnce() -> bool,
) -> ActionOutcome {
    let checked =
        tokio::task::spawn_blocking(move || prepare(&home, &record).map(|plan| (record, plan)))
            .await;
    let (record, plan) = match checked {
        Ok(Ok(value)) => value,
        Ok(Err(error)) if error.kind() == io::ErrorKind::Other => return failed(error.to_string()),
        Ok(Err(error)) => return failed(format!("Couldn't check this saved copy. {error}")),
        Err(_) => return failed("The archive check stopped. Try again."),
    };
    if !begin().await {
        return failed("Couldn't confirm the deletion with the hub. Refresh and try again.");
    }
    let already_gone = plan.is_none();
    if let Some(plan) = plan {
        match tokio::task::spawn_blocking(move || plan.finish(&record)).await {
            Ok(Ok(())) => {}
            _ => {
                return failed(
                    "Couldn't finish deleting this copy. Check the share and try again.",
                );
            }
        }
    }
    succeeded(ActionResult::ArchiveDeleted { already_gone })
}

#[test]
fn deletion_requires_file_lock_support() {
    let error = TryLockError::Error(io::ErrorKind::Unsupported.into());
    let message = require_lock(Err(error)).unwrap_err().to_string();
    assert!(message.contains("Enable file locking"));
    assert!(!message.contains("folder"));
}
