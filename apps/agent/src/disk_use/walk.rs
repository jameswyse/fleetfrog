use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::ErrorKind;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::rc::Rc;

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

#[derive(Debug, Default, PartialEq, Eq)]
pub struct CheckoutUse {
    pub bytes: u64,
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
}

fn rebuildable(candidates: Vec<Candidate>, stop: &Cancel) -> BTreeMap<&'static str, u64> {
    let mut by_repository: HashMap<Rc<PathBuf>, Vec<Candidate>> = HashMap::new();
    let mut sizes = BTreeMap::new();

    for candidate in candidates {
        by_repository
            .entry(candidate.repository.clone())
            .or_default()
            .push(candidate);
    }

    for (repository, candidates) in by_repository {
        let paths: Vec<&Path> = candidates
            .iter()
            .filter_map(|candidate| candidate.path.strip_prefix(&*repository).ok())
            .collect();
        let ignored = ignored_by_git(&repository, &paths, stop);

        for (candidate, path) in candidates.iter().zip(&paths) {
            if ignored.contains(*path) {
                *sizes.entry(candidate.name).or_default() += candidate.bytes;
            }
        }
    }

    sizes
}

pub struct Walk {
    stop: Cancel,
    started_seconds: i64,
    claimed: HashSet<PathBuf>,
    counted_by_device: HashMap<u64, HashSet<u64>>,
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
        self.measure(
            checkout,
            Part::Source {
                repository: Rc::new(checkout.to_path_buf()),
            },
        )
    }

    fn measure(&mut self, start: &Path, part: Part) -> Result<CheckoutUse, Stopped> {
        let mut found = CheckoutUse::default();
        let mut candidates: Vec<Candidate> = Vec::new();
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

            if let Part::Candidate(index) = part {
                candidates[index].bytes += bytes;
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
                                candidates.push(Candidate {
                                    repository: repository.clone(),
                                    path: child.clone(),
                                    name,
                                    bytes: 0,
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

        found.rebuildable = rebuildable(candidates, &self.stop);

        if self.stop.is_cancelled() {
            Err(Stopped)
        } else {
            Ok(found)
        }
    }
}
