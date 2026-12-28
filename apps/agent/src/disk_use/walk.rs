use aws_lc_rs::digest::{Context, Digest, SHA256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{ErrorKind, Read};
use std::ops::ControlFlow;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::listing::{Entry, FileSize, Folder};
use crate::inspect::cache_folder_name;
use crate::process::{Cancel, ignored_by_git};
use crate::protocol::BuildFolder;
use crate::time::Utc;

const FINDER_SETTINGS: &str = ".DS_Store";

#[derive(Debug, PartialEq, Eq)]
pub struct Stopped;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct FolderUse {
    pub bytes: u64,
    pub incomplete: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct CheckoutUse {
    pub bytes: u64,
    pub private_bytes: u64,
    pub private_size_unknown: bool,
    pub private_rebuildable_bytes: u64,
    pub unclassified_bytes: u64,
    pub incomplete: bool,
    pub build_folders: Vec<BuildFolder>,
    pub rebuildable: BTreeMap<&'static str, u64>,
    pub modified_seconds: Option<i64>,
}

#[derive(Clone)]
enum Part {
    Unsorted,
    Source,
    Candidate(usize),
}

struct Candidate {
    path: PathBuf,
    name: &'static str,
    bytes: u64,
    private_bytes: u64,
    contents: DefaultHasher,
}

impl Candidate {
    fn new(path: PathBuf, name: &'static str) -> Self {
        Self {
            path,
            name,
            bytes: 0,
            private_bytes: 0,
            contents: DefaultHasher::new(),
        }
    }

    fn snapshot(&self, root: &Path) -> Option<BuildFolder> {
        let path = self.path.strip_prefix(root).ok()?.to_str()?;
        let info = self.path.symlink_metadata().ok()?;
        if !info.is_dir() || path.chars().any(char::is_control) {
            return None;
        }
        let identity = (
            info.dev(),
            info.ino(),
            info.ctime(),
            info.ctime_nsec(),
            self.contents.finish(),
        );
        Some(BuildFolder {
            path: path.to_owned(),
            stamp: crate::sha256_hex(format!("{identity:?}").as_bytes()),
        })
    }
}

const PATHS_PER_CHECK: usize = 200;

fn count_rebuildable(
    root: &Path,
    candidates: Vec<Candidate>,
    stop: &Cancel,
    found: &mut CheckoutUse,
) {
    for batch in candidates.chunks(PATHS_PER_CHECK) {
        if stop.is_cancelled() {
            return;
        }
        let paths: Vec<&Path> = batch
            .iter()
            .map(|candidate| {
                candidate
                    .path
                    .strip_prefix(root)
                    .expect("candidate within repository")
            })
            .collect();
        let Some(ignored) = ignored_by_git(root, &paths) else {
            found.incomplete = true;
            found.unclassified_bytes += batch.iter().map(|candidate| candidate.bytes).sum::<u64>();
            continue;
        };
        for (candidate, path) in batch.iter().zip(paths) {
            if ignored.contains(path) {
                *found.rebuildable.entry(candidate.name).or_default() += candidate.bytes;
                found.private_rebuildable_bytes += candidate.private_bytes;
                if let Some(folder) = candidate.snapshot(root) {
                    found.build_folders.push(folder);
                } else {
                    found.incomplete = true;
                }
            }
        }
    }
}

struct SharedFile {
    changed: (i64, i64),
    digest: Digest,
}

#[derive(Default)]
struct SharedFiles(HashMap<(u64, u64), SharedFile>);

impl SharedFiles {
    fn digest(
        &mut self,
        path: &Path,
        device: u64,
        size: &FileSize,
        stop: &Cancel,
    ) -> Option<&Digest> {
        let key = (device, size.inode);
        if !self
            .0
            .get(&key)
            .is_some_and(|file| file.changed == size.changed)
        {
            let digest = read_shared_file(path, device, size, stop)?;
            self.0.insert(
                key,
                SharedFile {
                    changed: size.changed,
                    digest,
                },
            );
        }
        self.0.get(&key).map(|file| &file.digest)
    }
}

fn read_shared_file(path: &Path, device: u64, size: &FileSize, stop: &Cancel) -> Option<Digest> {
    let info = path.symlink_metadata().ok()?;
    if info.dev() != device || info.ino() != size.inode {
        return None;
    }
    if info.is_symlink() {
        let target = path.read_link().ok()?;
        return Some(aws_lc_rs::digest::digest(
            &SHA256,
            target.as_os_str().as_encoded_bytes(),
        ));
    }
    if !info.is_file() {
        return None;
    }
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let info = file.metadata().ok()?;
    if !info.is_file() || info.dev() != device || info.ino() != size.inode {
        return None;
    }
    let mut digest = Context::new(&SHA256);
    let mut buffer = [0; 32 * 1024];
    while !stop.is_cancelled() {
        let n = file.read(&mut buffer).ok()?;
        if n == 0 {
            let current = file.metadata().ok()?;
            return ((current.ctime(), current.ctime_nsec()) == size.changed)
                .then(|| digest.finish());
        }
        digest.update(&buffer[..n]);
    }
    None
}

#[cfg(target_os = "linux")]
fn record_mappings(maps: &[u8], mapped: &mut HashSet<(u64, u64)>) {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    fn file(line: &[u8]) -> Option<(u64, u64, &[u8])> {
        let mut fields = line.splitn(6, |b| *b == b' ');
        let mode = fields.nth(1)?;
        if mode.get(1) != Some(&b'w') || mode.get(3) != Some(&b's') {
            return None;
        }
        let (major, minor) = std::str::from_utf8(fields.nth(1)?).ok()?.split_once(':')?;
        let inode = std::str::from_utf8(fields.next()?).ok()?.parse().ok()?;
        if inode == 0 {
            return None;
        }
        let device = libc::makedev(
            u32::from_str_radix(major, 16).ok()?,
            u32::from_str_radix(minor, 16).ok()?,
        );
        Some((
            device,
            inode,
            fields.next().unwrap_or_default().trim_ascii_start(),
        ))
    }

    for (device, inode, name) in maps.split(|b| *b == b'\n').filter_map(file) {
        mapped.insert((device, inode));
        let path = Path::new(OsStr::from_bytes(name));
        if path.is_absolute()
            && let Ok(info) = path.symlink_metadata()
            && info.ino() == inode
        {
            mapped.insert((info.dev(), inode));
        }
    }
}

#[cfg(target_os = "linux")]
fn writable_mappings() -> HashSet<(u64, u64)> {
    let mut mapped = HashSet::new();
    if let Ok(processes) = std::fs::read_dir("/proc") {
        for entry in processes.flatten() {
            if entry
                .file_name()
                .as_encoded_bytes()
                .iter()
                .all(u8::is_ascii_digit)
                && let Ok(maps) = std::fs::read(entry.path().join("maps"))
            {
                record_mappings(&maps, &mut mapped);
            }
        }
    }
    mapped
}

#[cfg(not(target_os = "linux"))]
fn writable_mappings() -> HashSet<(u64, u64)> {
    HashSet::new()
}

pub struct Walk {
    stop: Cancel,
    started_seconds: i64,
    claimed: HashSet<PathBuf>,
    counted_by_device: HashMap<u64, HashSet<u64>>,
    shared_files: SharedFiles,
    hash_contents: Arc<HashSet<(u64, u64)>>,
}

impl Walk {
    pub fn new(stop: Cancel, claimed: HashSet<PathBuf>) -> Walk {
        Self::with_shared_files(stop, claimed, Arc::new(writable_mappings()))
    }

    fn with_shared_files(
        stop: Cancel,
        claimed: HashSet<PathBuf>,
        hash_contents: Arc<HashSet<(u64, u64)>>,
    ) -> Walk {
        Walk {
            stop,
            started_seconds: Utc::now().millis() / 1000,
            claimed,
            counted_by_device: HashMap::new(),
            shared_files: SharedFiles::default(),
            hash_contents,
        }
    }

    pub fn measure_folder(&mut self, folder: &Path) -> Result<FolderUse, Stopped> {
        let found = self.measure(folder, Part::Unsorted)?;

        Ok(FolderUse {
            bytes: found.bytes,
            incomplete: found.incomplete,
        })
    }

    pub fn measure_checkout(&mut self, checkout: &Path) -> Result<CheckoutUse, Stopped> {
        self.measure(checkout, Part::Source)
    }

    fn measure(&mut self, start: &Path, part: Part) -> Result<CheckoutUse, Stopped> {
        let mut candidates = Vec::new();
        let mut found = self.measure_from(start, start, part, &mut candidates)?;
        count_rebuildable(start, candidates, &self.stop, &mut found);
        found.build_folders.sort();
        if self.stop.is_cancelled() {
            Err(Stopped)
        } else {
            Ok(found)
        }
    }

    pub fn has_writable_mapping(&self) -> bool {
        self.shared_files
            .0
            .keys()
            .any(|key| self.hash_contents.contains(key))
    }

    pub fn shared_inodes(self) -> HashSet<(u64, u64)> {
        self.shared_files.0.into_keys().collect()
    }

    pub fn unchanged(
        root: &Path,
        folders: &[BuildFolder],
        shared: Arc<HashSet<(u64, u64)>>,
    ) -> bool {
        let mut walk = Self::with_shared_files(Cancel::new(), HashSet::new(), shared);
        for batch in folders.chunks(PATHS_PER_CHECK) {
            let paths: Vec<_> = batch.iter().map(|folder| Path::new(&folder.path)).collect();
            let Some(ignored) = ignored_by_git(root, &paths) else {
                return false;
            };
            if !paths.iter().all(|path| ignored.contains(*path)) {
                return false;
            }
        }
        folders.iter().all(|folder| {
            let path = root.join(&folder.path);
            walk.recheck(root, &path).as_ref() == Some(folder)
        })
    }

    fn recheck(&mut self, root: &Path, path: &Path) -> Option<BuildFolder> {
        let name = cache_folder_name(path.file_name()?.to_str()?)?;
        let mut candidates = vec![Candidate::new(path.to_owned(), name)];
        let found = self
            .measure_from(root, path, Part::Candidate(0), &mut candidates)
            .ok()?;
        if found.incomplete {
            return None;
        }
        candidates.first()?.snapshot(root)
    }

    fn measure_from(
        &mut self,
        root: &Path,
        start: &Path,
        part: Part,
        candidates: &mut Vec<Candidate>,
    ) -> Result<CheckoutUse, Stopped> {
        let mut found = CheckoutUse::default();
        let mut pending = vec![(start.to_path_buf(), part)];
        let mut start_device = None;

        while let Some((path, mut part)) = pending.pop() {
            let folder = match Folder::open(&path) {
                Ok(folder) => folder,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(_) => {
                    found.incomplete = true;
                    continue;
                }
            };

            if *start_device.get_or_insert(folder.device) != folder.device {
                continue;
            }

            let counted = self.counted_by_device.entry(folder.device).or_default();
            let mut bytes = folder.own_bytes;
            let mut private_bytes = folder.own_bytes;
            let mut folders = Vec::new();
            let mut is_repository = false;
            let mut note_change = |seconds: i64| {
                if !matches!(part, Part::Unsorted) && seconds <= self.started_seconds {
                    found.modified_seconds = found.modified_seconds.max(Some(seconds));
                }
            };

            note_change(folder.modified_seconds);

            let listed = folder.list(|entry| {
                match entry {
                    Entry::Folder(name) => {
                        is_repository |= name == ".git";
                        folders.push(name);
                    }
                    Entry::Unreadable => found.incomplete = true,
                    Entry::File { name, size } => {
                        is_repository |= name == ".git";

                        if size.shared_id.is_none_or(|id| counted.insert(id)) {
                            bytes += size.bytes;
                        }
                        match size.private_bytes {
                            Some(allocated) => private_bytes += allocated,
                            None => found.private_size_unknown = true,
                        }

                        if let Part::Candidate(index) = part {
                            let contents = &mut candidates[index].contents;
                            (
                                &name,
                                size.logical_bytes,
                                size.modified_seconds,
                                size.modified_nanos,
                                size.inode,
                            )
                                .hash(contents);
                            let key = (folder.device, size.inode);
                            if size.linked || self.hash_contents.contains(&key) {
                                match self.shared_files.digest(
                                    &path.join(&name),
                                    folder.device,
                                    &size,
                                    &self.stop,
                                ) {
                                    Some(digest) => digest.as_ref().hash(contents),
                                    None => found.incomplete = true,
                                }
                            } else {
                                size.changed.hash(contents);
                            }
                        }
                        if name != FINDER_SETTINGS {
                            note_change(size.modified_seconds);
                        }
                    }
                }

                if self.stop.is_cancelled() {
                    ControlFlow::Break(())
                } else {
                    ControlFlow::Continue(())
                }
            });

            if self.stop.is_cancelled() {
                return Err(Stopped);
            }

            found.incomplete |= listed.is_err();
            found.bytes += bytes;
            found.private_bytes += private_bytes;

            if let Part::Candidate(index) = part {
                (&path, folder.modified_seconds).hash(&mut candidates[index].contents);
                candidates[index].bytes += bytes;
                candidates[index].private_bytes += private_bytes;
            }

            if is_repository && path != root && matches!(part, Part::Source) {
                part = Part::Unsorted;
            }

            for name in folders {
                let child = path.join(&name);

                if self.claimed.contains(&child) {
                    continue;
                }

                let part = match &part {
                    Part::Source if name == ".git" => Part::Unsorted,
                    Part::Source => match name.to_str().and_then(cache_folder_name) {
                        Some(name) => {
                            candidates.push(Candidate::new(child.clone(), name));
                            Part::Candidate(candidates.len() - 1)
                        }
                        None => part.clone(),
                    },
                    Part::Unsorted | Part::Candidate(_) => part.clone(),
                };

                pending.push((child, part));
            }
        }

        Ok(found)
    }
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn a_subvolume_can_report_a_different_device_from_the_process_mapping() {
    let home = crate::test_support::Sandbox::new();
    let path = home.path("target/report with spaces");
    std::fs::create_dir_all(home.path("target")).unwrap();
    std::fs::write(&path, "in use").unwrap();
    let info = std::fs::metadata(&path).unwrap();
    let device = libc::makedev(0, 12345);
    assert_ne!(device, info.dev());
    let line = format!("1000-2000 rw-s 00000000 00:3039 {}    {path}\n", info.ino());
    let mut mapped = HashSet::new();
    record_mappings(line.as_bytes(), &mut mapped);
    assert!(mapped.contains(&(device, info.ino())));
    assert!(mapped.contains(&(info.dev(), info.ino())));
}
