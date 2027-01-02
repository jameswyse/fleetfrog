mod containers;
mod large_items;
pub mod listing;
pub mod package_caches;
mod places;
mod priority;
mod readiness;
mod snapshots;
mod walk;

use std::collections::{BTreeMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use crate::cancel::Cancel;
use crate::disks::{HomeDisk, read_disks_with};
use crate::git::CheckoutLocation;
use crate::history::folder_places::{Places, places_of};
use crate::private_folders::Boundaries;
use crate::protocol::{
    CheckoutDiskUse, DiskUse, DiskUseGroup, DiskUseKind, DiskUsePart, DiskUseResult, LargeItems,
    Placement, Worktree,
};
use crate::silent_drives::ask;
use crate::time::Utc;
pub use places::{Place, session_places, tool_name};
pub use readiness::Readiness;
use walk::{Stopped, Walk};

const TIME_LIMIT: Duration = Duration::from_secs(60 * 60);
const LARGE_ITEMS_LIMIT: Duration = Duration::from_secs(10 * 60);
const LARGE_ITEMS_END: Duration = Duration::from_secs(50 * 60);

pub struct MeasuredFolders {
    pub checkouts: Vec<CheckoutLocation>,
    pub archive: Option<String>,
    pub trash: Option<String>,
    pub home: String,
    pub sessions: Vec<Place>,
    pub may_name_folders_except: Option<Vec<PathBuf>>,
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
            trash: claims.claim_places(
                folders
                    .trash
                    .map(|path| Place {
                        name: "Trash",
                        path: path.into(),
                    })
                    .into_iter()
                    .collect(),
            ),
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
    large_items: Option<LargeItems>,
}

async fn measure_starts(starts: Starts, walk: &mut Walk) -> Result<Measured, Stopped> {
    let package_caches = measure_places(walk, DiskUseKind::PackageCaches, &starts.package_caches)?;
    let mut rebuildable = Sizes::default();
    let mut repositories = Sizes::default();
    let mut incomplete = starts.skipped_checkouts;
    let mut checkouts = Vec::new();

    for Start { path, of: checkout } in starts.checkouts {
        let mut target = crate::protocol::CleanupTarget::measure(&checkout).await;
        let found = walk.measure_checkout(&path)?;
        if let Some(target) = &mut target
            && matches!(checkout.worktree, Worktree::Linked { .. })
        {
            target.build_stamp = Some(build_stamp(&found.build_folders));
        }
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
            rebuildable_folders: found.build_folders,
            cleanup: target.filter(|_| !found.incomplete),
            path: checkout.path,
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
        large_items: None,
    })
}

async fn measure_folders(
    mut folders: MeasuredFolders,
    disk: HomeDisk,
    stop: &Cancel,
    repositories_only: bool,
    container_storage: Option<PathBuf>,
) -> Option<Result<Measured, Stopped>> {
    let end = Instant::now() + LARGE_ITEMS_END;
    let (sender, measured) = tokio::sync::oneshot::channel();
    let stop = stop.clone();

    let runtime = tokio::runtime::Handle::current();
    std::thread::spawn(move || {
        if !repositories_only {
            priority::run_in_background();
        }

        let may_name_folders_except = folders
            .may_name_folders_except
            .take()
            .filter(|_| !repositories_only);
        let (mut starts, mut claimed) = Starts::claim(folders, &disk);
        claimed.extend(container_storage);
        if repositories_only {
            starts.package_caches.clear();
            starts.sessions.clear();
            starts.archive.clear();
            starts.trash.clear();
        }
        let mut walk = Walk::new(stop, claimed);
        let measured = runtime
            .block_on(measure_starts(starts, &mut walk))
            .and_then(|measured| {
                let until = end.min(Instant::now() + LARGE_ITEMS_LIMIT);

                Ok(Measured {
                    large_items: may_name_folders_except
                        .and_then(|private| large_items::Places::on(&disk, private))
                        .map(|places| walk.find_large_items(&places, until))
                        .transpose()?,
                    ..measured
                })
            });
        let _ = sender.send(measured);
    });

    measured.await.ok()
}

pub async fn leave_out_worktrees_of(private: &Boundaries, large_items: &mut LargeItems) {
    for item in std::mem::take(&mut large_items.items) {
        let path = item.path.clone();
        let places = ask(&item.path, move || places_of(&path)).await;

        if let Ok(Ok(Places::Known(places))) = places
            && !private.hold(&places)
        {
            large_items.items.push(item);
        }
    }
}

pub fn recheck_build_folders() -> Walk {
    Walk::new(Cancel::new(), HashSet::new())
}

pub fn build_stamp(folders: &[crate::protocol::BuildFolder]) -> String {
    crate::sha256_hex(
        &serde_json::to_vec(folders).expect("build folder paths and stamps are strings"),
    )
}

pub async fn build_folders(
    path: &str,
    claimed: HashSet<PathBuf>,
) -> Option<Vec<crate::protocol::BuildFolder>> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut walk = Walk::new(Cancel::new(), claimed);
        let found = walk.measure_checkout(Path::new(&path)).ok()?;
        (!found.incomplete).then_some(found.build_folders)
    })
    .await
    .ok()?
}

pub async fn measure(
    folders: MeasuredFolders,
    stop: &Cancel,
    repositories_only: bool,
) -> Option<DiskUseResult> {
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
    let containers = if repositories_only {
        None
    } else {
        containers::measure(&folders.home, &disk).await
    };
    let (containers, storage) = containers
        .map(|containers| (containers.group, containers.storage))
        .unzip();
    let local_snapshots = if repositories_only {
        None
    } else {
        snapshots::count(&disk).await
    };
    let limit = stop.child();
    let walked = tokio::time::timeout(
        TIME_LIMIT,
        measure_folders(folders, disk, &limit, repositories_only, storage.flatten()),
    )
    .await;

    limit.cancel();

    let Measured {
        mut groups,
        checkouts,
        large_items,
    } = match walked {
        Ok(Some(Ok(measured))) => measured,
        Ok(Some(Err(Stopped))) => return None,
        Ok(None) => return failed("The agent couldn't finish measuring this disk."),
        Err(_) => return failed("Measuring took longer than an hour, so the agent stopped."),
    };

    groups.extend(containers);

    Some(DiskUseResult::Measured {
        r#use: DiskUse {
            measured_at: Utc::now(),
            disk: space,
            shares_blocks,
            groups,
            checkouts,
            large_items,
            local_snapshots,
        },
    })
}

#[cfg(test)]
mod tests;
