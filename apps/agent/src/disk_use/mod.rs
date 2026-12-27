mod containers;
mod listing;
mod places;
mod priority;
mod readiness;
mod refresh;
mod walk;

use crate::scanner::DiskStamp;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use crate::disks::{HomeDisk, read_disks_with};
use crate::git::CheckoutLocation;
use crate::process::Cancel;
use crate::protocol::{
    CheckoutDiskUse, DiskUse, DiskUseGroup, DiskUseKind, DiskUsePart, DiskUseResult, Placement,
    Worktree,
};
use crate::time::Utc;
pub use places::{Place, session_places};
pub use readiness::Readiness;
pub use refresh::Cache;
use refresh::{Readings, Snapshot};
use walk::{Stopped, Walk};

const TIME_LIMIT: Duration = Duration::from_secs(60 * 60);

pub struct MeasuredFolders {
    pub checkouts: Vec<CheckoutLocation>,
    pub archive: Option<String>,
    pub trash: String,
    pub home: String,
    pub sessions: Vec<Place>,
}

struct Start<Of> {
    path: PathBuf,
    of: Of,
}

struct Starts {
    shares_blocks: bool,
    package_caches: Vec<Start<&'static str>>,
    checkouts: Vec<Start<CheckoutLocation>>,
    sessions: Vec<Start<&'static str>>,
    trash: Vec<Start<&'static str>>,
    archive: Vec<Start<&'static str>>,
    skipped_checkouts: bool,
}

struct Claims<'a> {
    disk: &'a HomeDisk,
    claimed: HashSet<PathBuf>,
}

impl Claims<'_> {
    fn claim<Of>(&mut self, path: &Path, of: Of) -> Option<Start<Of>> {
        let (path, may_be_measured) = match path.canonicalize() {
            Ok(path) => {
                let is_on_disk = self.disk.holds(&path);

                (path, is_on_disk)
            }
            Err(error) => (path.into(), error.kind() != ErrorKind::NotFound),
        };
        let is_wanted = may_be_measured
            && !self.disk.home.starts_with(&path)
            && self.claimed.insert(path.clone());

        is_wanted.then_some(Start { path, of })
    }

    fn claim_places(&mut self, places: Vec<Place>) -> Vec<Start<&'static str>> {
        places
            .into_iter()
            .filter_map(|place| self.claim(&place.path, place.name))
            .collect()
    }
}

impl Starts {
    fn claim(folders: MeasuredFolders, disk: &HomeDisk) -> (Starts, HashSet<PathBuf>) {
        let home = &disk.home;
        let mut claims = Claims {
            disk,
            claimed: HashSet::new(),
        };
        let mut checkouts: Vec<CheckoutLocation> = folders
            .checkouts
            .into_iter()
            .filter(|checkout| checkout.placement == Placement::Repositories)
            .collect();
        let known_checkouts = checkouts.len();

        checkouts.retain(|checkout| !home.starts_with(&checkout.path));
        checkouts.sort_by(|a, b| a.path.cmp(&b.path));

        let starts = Starts {
            shares_blocks: disk.shares_blocks(),
            skipped_checkouts: checkouts.len() < known_checkouts,
            package_caches: claims.claim_places(places::package_caches(home)),
            checkouts: checkouts
                .into_iter()
                .filter_map(|checkout| claims.claim(Path::new(&checkout.path.clone()), checkout))
                .collect(),
            sessions: claims.claim_places(folders.sessions),
            trash: claims.claim_places(vec![Place {
                name: "Trash",
                path: folders.trash.into(),
            }]),
            archive: claims.claim_places(
                folders
                    .archive
                    .into_iter()
                    .map(|archive| Place {
                        name: "Archive",
                        path: archive.into(),
                    })
                    .collect(),
            ),
        };

        (starts, claims.claimed)
    }
}

#[derive(Default)]
struct Sizes {
    by_name: BTreeMap<&'static str, u64>,
    incomplete: bool,
}

impl Sizes {
    fn into_group(self, kind: DiskUseKind) -> DiskUseGroup {
        let mut parts: Vec<DiskUsePart> = self
            .by_name
            .into_iter()
            .filter(|(_, bytes)| *bytes > 0)
            .map(|(name, bytes)| DiskUsePart {
                name: name.into(),
                bytes,
            })
            .collect();

        parts.sort_by_key(|part| std::cmp::Reverse(part.bytes));

        DiskUseGroup {
            kind,
            bytes: parts.iter().map(|part| part.bytes).sum(),
            incomplete: self.incomplete,
            parts,
        }
    }
}

fn measure_places(
    walk: &mut Walk,
    kind: DiskUseKind,
    starts: &[Start<&'static str>],
) -> Result<DiskUseGroup, Stopped> {
    let mut sizes = Sizes::default();

    for start in starts {
        let found = walk.measure_folder(&start.path)?;

        *sizes.by_name.entry(start.of).or_default() += found.bytes;
        sizes.incomplete |= found.incomplete;
    }

    Ok(sizes.into_group(kind))
}

fn modified_seconds(path: &Path) -> Option<i64> {
    let modified = path.metadata().ok()?.modified().ok()?;

    i64::try_from(
        modified
            .duration_since(SystemTime::UNIX_EPOCH)
            .ok()?
            .as_secs(),
    )
    .ok()
}

struct Measured {
    groups: Vec<DiskUseGroup>,
    checkouts: Vec<CheckoutDiskUse>,
}

fn measure_starts(starts: Starts, walk: &mut Walk) -> Result<Measured, Stopped> {
    walk.check_moves(&starts);
    let measured = read_starts(&starts, walk)?;
    if walk.recount_if_sharing_changed() {
        read_starts(&starts, walk)
    } else {
        Ok(measured)
    }
}

fn read_starts(starts: &Starts, walk: &mut Walk) -> Result<Measured, Stopped> {
    let package_caches = measure_places(walk, DiskUseKind::PackageCaches, &starts.package_caches)?;
    let mut rebuildable = Sizes::default();
    let mut repositories = Sizes::default();
    let mut incomplete = starts.skipped_checkouts;
    let mut checkouts = Vec::new();

    for Start { path, of: checkout } in &starts.checkouts {
        let found = walk.measure_checkout(path)?;
        let rebuildable_bytes = found.rebuildable.values().sum();
        let last_commit = modified_seconds(&Path::new(&checkout.git_directory).join("logs/HEAD"));

        for (name, bytes) in found.rebuildable {
            *rebuildable.by_name.entry(name).or_default() += bytes;
        }

        *repositories
            .by_name
            .entry(match checkout.worktree {
                Worktree::Linked { .. } => "Worktrees",
                _ => "Main copies",
            })
            .or_default() += found.bytes - rebuildable_bytes - found.unclassified_bytes;
        incomplete |= found.incomplete;
        let can_estimate =
            !starts.shares_blocks && !found.incomplete && !found.private_size_unknown;
        checkouts.push(CheckoutDiskUse {
            path: checkout.path.clone(),
            bytes: found.bytes,
            rebuildable_bytes,
            private_bytes: can_estimate.then_some(found.private_bytes),
            private_rebuildable_bytes: can_estimate.then_some(found.private_rebuildable_bytes),
            changed_at: found
                .modified_seconds
                .max(last_commit)
                .map(|seconds| Utc::from_millis(seconds * 1000)),
            incomplete: found.incomplete,
        });
    }

    repositories.incomplete = incomplete;
    rebuildable.incomplete = incomplete;
    checkouts.sort_by_key(|checkout| std::cmp::Reverse(checkout.bytes));

    Ok(Measured {
        groups: vec![
            repositories.into_group(DiskUseKind::Repositories),
            rebuildable.into_group(DiskUseKind::Rebuildable),
            measure_places(walk, DiskUseKind::Sessions, &starts.sessions)?,
            package_caches,
            measure_places(walk, DiskUseKind::Trash, &starts.trash)?,
            measure_places(walk, DiskUseKind::Archive, &starts.archive)?,
        ],
        checkouts,
    })
}

async fn measure_folders(
    folders: MeasuredFolders,
    disk: HomeDisk,
    stop: &Cancel,
    previous: Option<Arc<Snapshot>>,
    stamps: HashMap<PathBuf, DiskStamp>,
) -> Option<Result<(Measured, Readings), Stopped>> {
    let (sender, measured) = tokio::sync::oneshot::channel();
    let stop = stop.clone();

    std::thread::spawn(move || {
        priority::run_in_background();

        let (starts, claimed) = Starts::claim(folders, &disk);
        let mut walk = Walk::new(stop, claimed);
        if let Some(snapshot) = previous {
            walk.reuse(&snapshot.readings, &snapshot.changed(&stamps));
        }
        let result = measure_starts(starts, &mut walk);
        let _ = sender.send(result.map(|measured| (measured, walk.readings)));
    });

    measured.await.ok()
}

pub async fn measure(
    folders: MeasuredFolders,
    stop: &Cancel,
    cache: &std::sync::Mutex<Cache>,
    refresh: bool,
    stamps: HashMap<PathBuf, DiskStamp>,
) -> Option<DiskUseResult> {
    let started = SystemTime::now();
    let previous = if refresh {
        cache.lock().unwrap().previous()
    } else {
        None
    };
    let measured_at = previous.as_ref().map(|snapshot| snapshot.measured_at);
    let failed = |message: &str| {
        Some(DiskUseResult::Failed {
            message: message.into(),
        })
    };
    let disk = HomeDisk::read(&folders.home);
    let Some(space) = read_disks_with(&disk)
        .await
        .into_iter()
        .find(|disk| disk.holds_home)
    else {
        return failed("The agent couldn't read this disk's size.");
    };
    let shares_blocks = disk.shares_blocks();
    let containers = match &previous {
        Some(snapshot) => snapshot.containers.clone(),
        None => containers::measure(&folders.home, &disk).await,
    };
    let limit = stop.child();
    let walked = tokio::time::timeout(
        TIME_LIMIT,
        measure_folders(folders, disk, &limit, previous, stamps.clone()),
    )
    .await;

    limit.cancel();

    let (
        Measured {
            mut groups,
            checkouts,
        },
        readings,
    ) = match walked {
        Ok(Some(Ok(measured))) => measured,
        Ok(Some(Err(Stopped))) => return None,
        Ok(None) => return failed("The agent couldn't finish measuring this disk."),
        Err(_) => return failed("Measuring took longer than an hour, so the agent stopped."),
    };

    let measured_at = measured_at.unwrap_or_else(Utc::now);
    let mut cache = cache.lock().unwrap();
    if stop.is_cancelled() {
        return None;
    }
    cache.save(Snapshot {
        measured_at,
        containers: containers.clone(),
        started,
        checkouts: stamps,
        readings,
    });
    groups.extend(containers);

    Some(DiskUseResult::Measured {
        r#use: DiskUse {
            measured_at,
            disk: space,
            shares_blocks,
            groups,
            checkouts,
        },
    })
}

#[cfg(test)]
mod tests;
