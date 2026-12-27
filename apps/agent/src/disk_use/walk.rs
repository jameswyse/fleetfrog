use super::refresh::{Reading, Readings, SharedFiles};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::ErrorKind;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;

use super::listing::{Entry, Folder};
use crate::inspect::cache_folder_name;
use crate::process::{Cancel, ignored_by_git};
use crate::time::Utc;

const FINDER_SETTINGS: &str = ".DS_Store";

#[derive(Debug, PartialEq, Eq)]
pub struct Stopped;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct FolderUse {
    pub bytes: u64,
    pub incomplete: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CheckoutUse {
    pub bytes: u64,
    pub private_bytes: u64,
    pub private_size_unknown: bool,
    pub private_rebuildable_bytes: u64,
    pub unclassified_bytes: u64,
    pub incomplete: bool,
    pub rebuildable: BTreeMap<&'static str, u64>,
    pub modified_seconds: Option<i64>,
}

#[derive(Clone)]
enum Part {
    Unsorted,
    Source { repository: Rc<PathBuf> },
    Candidate(usize),
}

struct Candidate {
    repository: Rc<PathBuf>,
    path: PathBuf,
    name: &'static str,
    bytes: u64,
    private_bytes: u64,
}

const PATHS_PER_CHECK: usize = 200;

fn count_rebuildable(candidates: Vec<Candidate>, stop: &Cancel, found: &mut CheckoutUse) {
    let mut by_repository: HashMap<Rc<PathBuf>, Vec<Candidate>> = HashMap::new();

    for candidate in candidates {
        by_repository
            .entry(candidate.repository.clone())
            .or_default()
            .push(candidate);
    }

    for (repository, candidates) in by_repository {
        for batch in candidates.chunks(PATHS_PER_CHECK) {
            if stop.is_cancelled() {
                return;
            }
            let paths: Vec<&Path> = batch
                .iter()
                .map(|candidate| {
                    candidate
                        .path
                        .strip_prefix(&*repository)
                        .expect("candidate within repository")
                })
                .collect();
            let Some(ignored) = ignored_by_git(&repository, &paths) else {
                found.incomplete = true;
                found.unclassified_bytes +=
                    batch.iter().map(|candidate| candidate.bytes).sum::<u64>();
                continue;
            };
            for (candidate, path) in batch.iter().zip(paths) {
                if ignored.contains(path) {
                    *found.rebuildable.entry(candidate.name).or_default() += candidate.bytes;
                    found.private_rebuildable_bytes += candidate.private_bytes;
                }
            }
        }
    }
}

pub struct Walk {
    stop: Cancel,
    started_seconds: i64,
    claimed: HashSet<PathBuf>,
    previous: Readings,
    invalid: HashSet<PathBuf>,
    pub(super) readings: Readings,
    counted_by_device: HashMap<u64, HashSet<u64>>,
}

impl Walk {
    pub fn new(stop: Cancel, claimed: HashSet<PathBuf>) -> Walk {
        Walk {
            stop,
            started_seconds: Utc::now().millis() / 1000,
            claimed,
            previous: Readings::new(),
            invalid: HashSet::new(),
            readings: Readings::new(),
            counted_by_device: HashMap::new(),
        }
    }

    pub(super) fn reuse(&mut self, previous: &Readings, changed: &HashSet<PathBuf>) {
        let mut invalid = changed.clone();
        invalid.extend(
            self.claimed
                .iter()
                .filter(|path| !previous.contains_key(*path))
                .cloned(),
        );
        invalid.extend(
            previous
                .keys()
                .filter(|path| !self.claimed.contains(*path))
                .cloned(),
        );
        self.previous = previous.clone();
        for path in invalid {
            for ancestor in path.ancestors() {
                self.invalid.insert(ancestor.to_owned());
            }
        }
    }

    pub(super) fn check_moves(&mut self, starts: &super::Starts) {
        if self.previous.is_empty() {
            return;
        }
        if starts.checkouts.len()
            != self
                .previous
                .values()
                .filter(|reading| reading.checkout)
                .count()
            || starts.checkouts.iter().any(|start| {
                !self
                    .previous
                    .get(&start.path)
                    .is_some_and(|reading| reading.checkout && reading.same_root(&start.path))
            })
        {
            self.invalid.extend(
                starts
                    .archive
                    .iter()
                    .chain(&starts.trash)
                    .map(|start| start.path.clone()),
            );
        }
    }

    pub(super) fn recount_if_sharing_changed(&mut self) -> bool {
        if !self.readings.iter().any(|(path, current)| {
            self.previous
                .get(path)
                .is_some_and(|old| Arc::ptr_eq(current, old))
        }) {
            return false;
        }
        let differs = |a: &Readings, b: &Readings| {
            a.iter().any(|(path, reading)| {
                !reading.shared.ids.is_empty()
                    && b.get(path).is_none_or(|other| {
                        !Arc::ptr_eq(reading, other) && reading.shared != other.shared
                    })
            })
        };
        if !differs(&self.readings, &self.previous) && !differs(&self.previous, &self.readings) {
            return false;
        }
        self.previous.clear();
        self.readings.clear();
        self.counted_by_device.clear();
        true
    }

    pub fn measure_folder(&mut self, folder: &Path) -> Result<FolderUse, Stopped> {
        let found = self.measure(folder, Part::Unsorted)?;

        Ok(FolderUse {
            bytes: found.bytes,
            incomplete: found.incomplete,
        })
    }

    pub fn measure_checkout(&mut self, checkout: &Path) -> Result<CheckoutUse, Stopped> {
        self.measure(
            checkout,
            Part::Source {
                repository: Rc::new(checkout.to_path_buf()),
            },
        )
    }

    fn measure(&mut self, start: &Path, part: Part) -> Result<CheckoutUse, Stopped> {
        if self.stop.is_cancelled() {
            return Err(Stopped);
        }
        let checkout = matches!(part, Part::Source { .. });
        if let Some(reading) = self.previous.get(start)
            && !self.invalid.contains(start)
            && !reading.found.incomplete
            && reading.checkout == checkout
            && reading.same_root(start)
        {
            self.counted_by_device
                .entry(reading.shared.device)
                .or_default()
                .extend(&reading.shared.ids);
            self.readings.insert(start.to_owned(), reading.clone());
            return Ok(reading.found.clone());
        }
        let mut shared = SharedFiles::default();
        let mut generated = Vec::new();
        let mut found = CheckoutUse::default();
        let mut candidates: Vec<Candidate> = Vec::new();
        let mut pending = vec![(start.to_path_buf(), part)];
        let mut start_device = None;
        let mut inode = 0;

        while let Some((path, mut part)) = pending.pop() {
            let folder = match Folder::open(&path) {
                Ok(folder) => folder,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(_) => {
                    found.incomplete = true;
                    continue;
                }
            };

            if path == start {
                inode = folder.inode;
            }
            if *start_device.get_or_insert(folder.device) != folder.device {
                continue;
            }

            shared.device = folder.device;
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

                        if size.shared_id.is_none_or(|id| {
                            shared.ids.insert(id);
                            counted.insert(id)
                        }) {
                            bytes += size.bytes;
                        }
                        match size.private_bytes {
                            Some(allocated) => private_bytes += allocated,
                            None => found.private_size_unknown = true,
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
                candidates[index].bytes += bytes;
                candidates[index].private_bytes += private_bytes;
            }

            if is_repository && let Part::Source { repository } = &mut part {
                *repository = Rc::new(path.clone());
            }

            for name in folders {
                let child = path.join(&name);

                if self.claimed.contains(&child) {
                    continue;
                }

                let part = match &part {
                    Part::Source { .. } if name == ".git" => Part::Unsorted,
                    Part::Source { repository } => {
                        match name.to_str().and_then(cache_folder_name) {
                            Some(name) => {
                                generated.push(child.clone());
                                candidates.push(Candidate {
                                    repository: repository.clone(),
                                    path: child.clone(),
                                    name,
                                    bytes: 0,
                                    private_bytes: 0,
                                });
                                Part::Candidate(candidates.len() - 1)
                            }
                            None => part.clone(),
                        }
                    }
                    Part::Unsorted | Part::Candidate(_) => part.clone(),
                };

                pending.push((child, part));
            }
        }

        count_rebuildable(candidates, &self.stop, &mut found);

        if self.stop.is_cancelled() {
            Err(Stopped)
        } else {
            self.readings.insert(
                start.to_owned(),
                Arc::new(Reading {
                    checkout,
                    inode,
                    found: found.clone(),
                    shared,
                    generated,
                }),
            );
            Ok(found)
        }
    }
}
