use std::collections::{HashMap, HashSet};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use super::priority;
use super::walk::CheckoutUse;
use crate::protocol::DiskUseGroup;
use crate::scanner::{DiskStamp, Scanner};
use crate::time::Utc;

const PROBE_INTERVAL: Duration = Duration::from_secs(15 * 60);

#[derive(Default, PartialEq, Eq)]
pub(super) struct SharedFiles {
    pub device: u64,
    pub ids: HashSet<u64>,
}

pub(super) struct Reading {
    pub checkout: bool,
    pub inode: u64,
    pub found: CheckoutUse,
    pub shared: SharedFiles,
    pub generated: Vec<PathBuf>,
}

impl Reading {
    pub fn same_root(&self, path: &Path) -> bool {
        std::fs::symlink_metadata(path).is_ok_and(|metadata| {
            metadata.dev() == self.shared.device && metadata.ino() == self.inode
        })
    }
}

pub(super) type Readings = HashMap<PathBuf, Arc<Reading>>;

pub(super) struct Snapshot {
    pub measured_at: Utc,
    pub containers: Option<DiskUseGroup>,
    pub readings: Readings,
    pub started: SystemTime,
    pub checkouts: HashMap<PathBuf, DiskStamp>,
}

impl Snapshot {
    pub(super) fn changed(&self, current: &HashMap<PathBuf, DiskStamp>) -> HashSet<PathBuf> {
        let touched = |path: &Path| {
            !std::fs::symlink_metadata(path)
                .and_then(|entry| entry.modified())
                .is_ok_and(|time| time <= self.started)
        };
        let mut changed = HashSet::new();
        for (path, stamp) in current {
            if self.checkouts.get(path) != Some(stamp)
                || (self.readings.contains_key(path)
                    && stamp.edited.iter().any(|file| {
                        std::fs::symlink_metadata(path.join(file))
                            .and_then(|metadata| metadata.modified())
                            .is_ok_and(|time| time > self.started)
                    }))
            {
                changed.insert(path.clone());
            }
        }
        for path in self.checkouts.keys() {
            if !current.contains_key(path) {
                changed.insert(path.clone());
            }
        }
        for (path, reading) in &self.readings {
            if reading.checkout
                && (!reading.same_root(path)
                    || touched(path)
                    || reading.generated.iter().any(|item| touched(item)))
            {
                changed.insert(path.clone());
            }
        }
        changed
    }
}

#[derive(Default)]
pub struct Cache {
    latest: Option<Arc<Snapshot>>,
    checked: Option<Instant>,
    changed: bool,
}

impl Cache {
    pub fn due(cache: &Arc<Mutex<Self>>, scanner: &Arc<Scanner>) -> bool {
        let mut state = cache.lock().unwrap();
        let Some(snapshot) = state.latest.clone() else {
            return false;
        };
        if state.changed {
            return true;
        }
        if state
            .checked
            .is_some_and(|last| last.elapsed() >= PROBE_INTERVAL)
        {
            state.checked = None;
            let cache = cache.clone();
            let scanner = scanner.clone();
            std::thread::spawn(move || {
                priority::run_in_background();
                let changed = !snapshot.changed(&scanner.disk_stamps()).is_empty();
                let mut state = cache.lock().unwrap();
                if state
                    .latest
                    .as_ref()
                    .is_some_and(|latest| Arc::ptr_eq(latest, &snapshot))
                {
                    state.checked = Some(Instant::now());
                    state.changed = changed;
                }
            });
        }
        false
    }

    pub(super) fn previous(&self) -> Option<Arc<Snapshot>> {
        self.latest.clone()
    }

    pub(super) fn save(&mut self, snapshot: Snapshot) {
        self.latest = Some(Arc::new(snapshot));
        self.checked = Some(Instant::now());
        self.changed = false;
    }
}
