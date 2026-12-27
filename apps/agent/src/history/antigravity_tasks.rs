use rustix::fs::{Dir, Mode, OFlags, open, openat};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{File, Metadata};
use std::io::Read;
use std::os::fd::OwnedFd;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use super::sources::{ACTIVE_FOR, SessionFile, Source};

const LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Stamp {
    inode: u64,
    size: u64,
    changed: i64,
}

fn settled(metadata: Metadata) -> Option<Stamp> {
    (metadata.is_file()
        && metadata.nlink() == 1
        && metadata.len() > 0
        && metadata.modified().ok()?.elapsed().ok()? >= ACTIVE_FOR)
        .then(|| Stamp {
            inode: metadata.ino(),
            size: metadata.len(),
            changed: metadata.ctime() * 1_000_000_000 + metadata.ctime_nsec(),
        })
}

#[derive(Debug)]
pub(super) struct Files(BTreeMap<u64, Stamp>);

pub(super) fn with_tasks(mut file: SessionFile) -> SessionFile {
    if let Some(files) = files(&file.path) {
        file.source = Source::AntigravityTasks(files.into());
    }
    file
}

fn task_directory(log: &str) -> Option<OwnedFd> {
    let session = Path::new(log).ancestors().nth(3)?;
    let directory = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let root = open(session, directory, Mode::empty()).ok()?;
    let generated = openat(root, ".system_generated", directory, Mode::empty()).ok()?;
    openat(generated, "tasks", directory, Mode::empty()).ok()
}

fn files(log: &str) -> Option<Files> {
    let tasks = Path::new(log).ancestors().nth(2)?.join("tasks");
    let files: BTreeMap<_, _> = Dir::new(task_directory(log)?)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str().ok()?;
            let step = name
                .strip_prefix("task-")?
                .strip_suffix(".log")?
                .parse::<u64>()
                .ok()?;
            Some((step, settled(tasks.join(name).symlink_metadata().ok()?)?))
        })
        .collect();
    (!files.is_empty()).then_some(Files(files))
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Recorded(BTreeMap<u64, Option<Stamp>>);

impl Recorded {
    pub(super) fn matches(known: Option<&Self>, file: &SessionFile) -> bool {
        let files = match &file.source {
            Source::AntigravityTasks(files) => Some(&files.0),
            _ => None,
        };
        let Some(known) = known else {
            return files.is_none();
        };
        known
            .0
            .iter()
            .all(|(step, stamp)| files.and_then(|files| files.get(step)) == stamp.as_ref())
    }

    pub(super) fn output(&mut self, file: &SessionFile, step: u64) -> Option<String> {
        let stamp = match &file.source {
            Source::AntigravityTasks(files) => files.0.get(&step).copied(),
            _ => None,
        };
        self.0.insert(step, stamp);
        read(&file.path, step, stamp?)
    }
}

fn read(log: &str, step: u64, stamp: Stamp) -> Option<String> {
    let tasks = task_directory(log)?;
    let flags = OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = File::from(openat(tasks, format!("task-{step}.log"), flags, Mode::empty()).ok()?);
    if settled(file.metadata().ok()?)? != stamp {
        return None;
    }
    let mut bytes = Vec::new();
    (&file).take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if settled(file.metadata().ok()?)? != stamp {
        return None;
    }
    if bytes.len() as u64 > LIMIT {
        bytes.truncate(
            bytes
                .iter()
                .take(LIMIT as usize)
                .rposition(|b| *b == b'\n')
                .map_or(0, |n| n + 1),
        );
        bytes.extend_from_slice(b"[omitted]");
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::antigravity;
    use crate::history::transcript::{Checkpoint, read};
    use crate::test_support::Sandbox;
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt;
    use std::time::SystemTime;

    #[test]
    fn restoring_directory_access_recovers_unchanged_task_output() {
        let home = Sandbox::new();
        let file = antigravity::example(&home);
        let generated = Path::new(&file.path).ancestors().nth(2).unwrap();
        let tasks = generated.join("tasks");
        fs::create_dir(&tasks).unwrap();
        let task = File::create(tasks.join("task-15.log")).unwrap();
        task.set_len(12).unwrap();
        task.set_modified(SystemTime::UNIX_EPOCH).unwrap();
        fs::set_permissions(generated, Permissions::from_mode(0o100)).unwrap();
        let readable = generated.read_dir().is_ok();
        let mut recorded = Recorded::default();
        let blocked = with_tasks(file.clone());
        assert_eq!(recorded.output(&blocked, 15).is_some(), readable);
        assert!(Recorded::matches(Some(&recorded), &blocked));
        fs::set_permissions(generated, Permissions::from_mode(0o700)).unwrap();
        let restored = with_tasks(file);
        assert_eq!(Recorded::matches(Some(&recorded), &restored), readable);
        assert!(recorded.output(&restored, 15).is_some());
    }

    #[test]
    fn only_a_matching_command_invalidates_the_recorded_output() {
        let home = Sandbox::new();
        let file = antigravity::example(&home);
        let folder = Path::new(&file.path)
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("tasks");
        fs::create_dir(&folder).unwrap();
        let write = |name: &str| {
            let out = File::create(folder.join(name)).unwrap();
            out.set_len(12).unwrap();
            out.set_modified(SystemTime::UNIX_EPOCH).unwrap();
        };
        let start = Checkpoint::start(file.key.tool, Some(2));
        let scan = |source| read(source, &start, None, || false, |_| Ok(())).unwrap();
        let before = scan(&file);
        let mut previous = serde_json::to_value(&before).unwrap();
        previous["transcript"]["Antigravity"]
            .as_object_mut()
            .unwrap()
            .remove("tasks")
            .unwrap();
        let legacy: Checkpoint = serde_json::from_value(previous).unwrap();
        assert!(legacy.matches_index(&file));
        let mut longer = file.clone();
        let mut log = fs::OpenOptions::new()
            .append(true)
            .open(&file.path)
            .unwrap();
        std::io::Write::write_all(
            &mut log,
            b"{\"step_index\":27,\"type\":\"USER_INPUT\",\"content\":\"Continue\"}\n",
        )
        .unwrap();
        longer.size = log.metadata().unwrap().len();
        let resumed = read(&longer, &legacy, None, || false, |_| Ok(())).unwrap();
        assert!(resumed.events > legacy.events);
        write("task-16.log");
        assert!(before.matches_index(&with_tasks(file.clone())));
        write("task-15.log");
        let task = folder.join("task-15.log");
        fs::set_permissions(&task, Permissions::from_mode(0o000)).unwrap();
        let blocked = with_tasks(file.clone());
        assert!(!before.matches_index(&blocked));
        assert!(!resumed.matches_index(&blocked));
        let saved = scan(&blocked);
        assert!(saved.matches_index(&blocked));
        fs::set_permissions(&task, Permissions::from_mode(0o600)).unwrap();
        assert!(!saved.matches_index(&with_tasks(file)));
    }
}
