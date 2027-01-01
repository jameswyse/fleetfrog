use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::ops::ControlFlow;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use super::listing::{Entry, Folder};
use crate::cancel::Cancel;
use crate::inspect::cache_folder_name;
use crate::process::ignored_by_git;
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

pub struct Walk {
    pub(super) stop: Cancel,
    started_seconds: i64,
    pub(super) claimed: HashSet<PathBuf>,
    pub(super) counted_by_device: HashMap<u64, HashSet<u64>>,
}

impl Walk {
    pub fn new(stop: Cancel, claimed: HashSet<PathBuf>) -> Walk {
        Walk {
            stop,
            started_seconds: Utc::now().millis() / 1000,
            claimed,
            counted_by_device: HashMap::new(),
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

    pub async fn unchanged(mut self, root: &str, folders: &[BuildFolder]) -> Option<Self> {
        let root = PathBuf::from(root);
        let folders = folders.to_vec();
        tokio::task::spawn_blocking(move || {
            for batch in folders.chunks(PATHS_PER_CHECK) {
                let paths: Vec<_> = batch.iter().map(|folder| Path::new(&folder.path)).collect();
                let ignored = ignored_by_git(&root, &paths)?;
                if !paths.iter().all(|path| ignored.contains(*path)) {
                    return None;
                }
            }
            for folder in &folders {
                let path = root.join(&folder.path);
                if self.recheck(&root, &path).as_ref() != Some(folder) {
                    return None;
                }
            }
            Some(self)
        })
        .await
        .ok()?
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
        let rechecking = matches!(part, Part::Candidate(_));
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

                        if rechecking {
                            if size.linked {
                                counted.insert(size.inode);
                            }
                        } else if size.shared_id.is_none_or(|id| counted.insert(id)) {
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
                            let link_removed = rechecking && counted.contains(&size.inode);
                            if !size.linked && !link_removed {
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
                (
                    path.strip_prefix(root).expect("folder under the checkout"),
                    folder.modified_seconds,
                )
                    .hash(&mut candidates[index].contents);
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
