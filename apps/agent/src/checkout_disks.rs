use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::config::config_directory;
use crate::files::replace_private;
use crate::git::CheckoutLocation;
use crate::paths;
use crate::silent_drives::ask;

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Mounts {
    entries: BTreeMap<String, String>,
    volumes: BTreeMap<String, String>,
}

#[cfg(target_os = "macos")]
fn volume_uuid(point: &str) -> Option<String> {
    let path = std::ffi::CString::new(point).ok()?;
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    let mut result = [0u32; 5];
    let code = unsafe {
        libc::getattrlist(
            path.as_ptr(),
            (&mut attributes as *mut libc::attrlist).cast(),
            result.as_mut_ptr().cast(),
            size_of_val(&result),
            0,
        )
    };
    (code == 0 && result[0] == 20 && result[1..] != [0; 4]).then(|| format!("{:x?}", &result[1..]))
}

#[cfg(target_os = "macos")]
fn read_mounts() -> Option<Mounts> {
    let mut capacity = 32;
    loop {
        let mut records = Vec::<libc::statfs>::with_capacity(capacity);
        let bytes = (capacity * size_of::<libc::statfs>()).try_into().ok()?;
        let count = unsafe { libc::getfsstat(records.as_mut_ptr(), bytes, libc::MNT_NOWAIT) };
        let count = usize::try_from(count).ok()?;
        if count >= capacity {
            capacity *= 2;
            continue;
        }
        unsafe { records.set_len(count) };
        let mut mounts = BTreeMap::new();
        for record in records {
            let point = unsafe { std::ffi::CStr::from_ptr(record.f_mntonname.as_ptr()) };
            mounts.insert(
                point.to_string_lossy().into_owned(),
                unsafe { std::ffi::CStr::from_ptr(record.f_mntfromname.as_ptr()) }
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        return Some(Mounts {
            entries: mounts,
            volumes: BTreeMap::new(),
        });
    }
}

#[cfg(not(target_os = "macos"))]
fn read_mounts() -> Option<Mounts> {
    let text = std::fs::read("/proc/self/mountinfo").ok()?;
    let uuids: BTreeMap<_, _> = std::fs::read_dir("/dev/disk/by-uuid")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|link| {
            let target = std::fs::read_link(link.path()).ok()?;
            Some((
                format!("/dev/{}", target.file_name()?.to_str()?),
                link.file_name().to_str()?.to_string(),
            ))
        })
        .collect();
    let mut mounts = Mounts::default();
    for line in String::from_utf8_lossy(&text).lines() {
        let mount = crate::disks::parse_mount(line)?;
        mounts.add_mount(mount, &uuids);
    }
    Some(mounts)
}

impl Mounts {
    #[cfg(not(target_os = "macos"))]
    fn add_mount(&mut self, mount: crate::disks::Mount, uuids: &BTreeMap<String, String>) {
        let volume = uuids.get(&mount.source).cloned().unwrap_or_else(|| {
            if mount.point != "/" && (mount.source.starts_with("/dev/") || mount.source == "tmpfs")
            {
                format!("{}:{}", mount.source, mount.id)
            } else {
                mount.source
            }
        });
        self.volumes
            .insert(mount.point.clone(), format!("{volume}\0{}", mount.subtree));
        self.entries.insert(mount.point, mount.id);
    }

    pub async fn read() -> Result<Self, String> {
        ask("mount table", read_mounts)
            .await
            .ok()
            .flatten()
            .filter(|mounts| mounts.entries.contains_key("/"))
            .ok_or_else(|| "Couldn't read the list of mounted disks.".into())
    }

    #[cfg(target_os = "macos")]
    pub async fn identify(mut self, paths: Vec<&String>) -> Self {
        let points: HashSet<_> = paths
            .into_iter()
            .filter_map(|path| self.holding(path).map(String::from))
            .collect();
        for (point, id) in
            futures_util::future::join_all(points.into_iter().filter(|point| point != "/").map(
                |point| async move {
                    let root = point.clone();
                    let id = ask(&point, move || volume_uuid(&root)).await.ok().flatten();
                    (point, id)
                },
            ))
            .await
        {
            self.volumes.remove(&point);
            if let Some(id) = id {
                self.volumes.insert(point, id);
            } else if !self.entries[&point].starts_with("/dev/") {
                self.volumes
                    .insert(point.clone(), self.entries[&point].clone());
            }
        }
        self
    }

    fn holding(&self, path: &str) -> Option<&str> {
        Path::new(path).ancestors().find_map(|parent| {
            self.entries
                .get_key_value(parent.to_str()?)
                .map(|(point, _)| point.as_str())
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Disk {
    point: String,
    volume: Option<String>,
}

impl Disk {
    fn at(path: &str, mounts: &Mounts) -> Self {
        let point = mounts.holding(path).unwrap_or("/");
        Self {
            point: point.to_owned(),
            volume: mounts.volumes.get(point).cloned(),
        }
    }

    fn away(&self, mounts: &Mounts) -> bool {
        !mounts.entries.contains_key(&self.point)
            || self.volume.is_some() && mounts.volumes.get(&self.point) != self.volume.as_ref()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Folder {
    path: String,
    disk: Disk,
}

impl Folder {
    fn new(path: &str, mounts: &Mounts) -> Self {
        Self {
            path: path.into(),
            disk: Disk::at(path, mounts),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedCheckout {
    disk: Disk,
    git: Folder,
}

impl SavedCheckout {
    pub fn common(&self) -> &str {
        &self.git.path
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Inventory {
    pub checkouts: BTreeMap<String, SavedCheckout>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pending: BTreeMap<String, Vec<SavedCheckout>>,
    folders: BTreeMap<String, Folder>,
    #[serde(skip)]
    missing: HashSet<String>,
}

fn file() -> String {
    paths::join(&config_directory(), "checkout-disks.json")
}

impl Inventory {
    pub async fn load() -> Result<Self, String> {
        ask("checkout disks", || match std::fs::read(file()) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "Couldn't read the saved checkout folders.".to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error.to_string()),
        })
        .await
        .map_err(|_| "Couldn't read the saved checkout folders.")?
    }

    pub async fn save(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).expect("checkout folders encode as JSON");
        static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let writing = WRITE
            .try_lock()
            .map_err(|_| "The saved checkout folders are still being updated.")?;
        ask("checkout disks", move || {
            let _writing = writing;
            replace_private(&file(), &bytes)
        })
        .await
        .map_err(|_| "Couldn't save the checkout folders.")?
        .map_err(|error| error.to_string())
    }

    pub fn before_report(mut self, next: &Self) -> Self {
        for (path, checkout) in &next.checkouts {
            match self.checkouts.get(path) {
                None => {
                    self.checkouts.insert(path.clone(), checkout.clone());
                }
                Some(previous) if previous != checkout => {
                    let alternatives = self.pending.entry(path.clone()).or_default();
                    if !alternatives.contains(checkout) {
                        alternatives.push(checkout.clone());
                    }
                }
                Some(_) => {}
            }
        }
        self
    }

    pub fn follow<'a>(
        &mut self,
        locations: impl IntoIterator<Item = &'a CheckoutLocation>,
        mounts: &Mounts,
    ) {
        for location in locations {
            self.remember(&location.path, &location.common_directory, mounts);
        }
    }

    pub fn remove(&mut self, path: &str) {
        self.checkouts.remove(path);
        self.pending.remove(path);
    }

    fn remember(&mut self, path: &str, common: &str, mounts: &Mounts) {
        self.pending.remove(path);
        self.checkouts.insert(
            path.into(),
            SavedCheckout {
                disk: Disk::at(path, mounts),
                git: Folder::new(common, mounts),
            },
        );
    }

    pub fn set_folders(&mut self, folders: BTreeMap<String, String>, mounts: &Mounts) {
        for (name, path) in folders {
            if !self.folder_away(&name, mounts) {
                self.folders.insert(name, Folder::new(&path, mounts));
            }
        }
    }

    pub fn prune(&mut self, roots: &[String]) {
        self.folders.retain(|name, _| roots.contains(name));
    }

    fn places(&self) -> impl Iterator<Item = (&String, &Disk)> {
        self.checkouts
            .iter()
            .chain(self.pending.iter().flat_map(|(path, candidates)| {
                candidates.iter().map(move |checkout| (path, checkout))
            }))
            .flat_map(|(path, checkout)| {
                [
                    (path, &checkout.disk),
                    (&checkout.git.path, &checkout.git.disk),
                ]
            })
            .chain(
                self.folders
                    .values()
                    .map(|folder| (&folder.path, &folder.disk)),
            )
    }

    #[cfg(target_os = "macos")]
    pub async fn identify(
        &self,
        mut mounts: Mounts,
        locations: &[CheckoutLocation],
        roots: &[(String, String, crate::protocol::FolderStatus)],
        incremental: Option<(&Mounts, &[String])>,
    ) -> Mounts {
        let mut paths: Vec<_> = locations
            .iter()
            .flat_map(|location| [&location.path, &location.common_directory])
            .collect();
        if let Some((before, removed)) = incremental {
            mounts.volumes.clone_from(&before.volumes);
            for path in removed {
                paths.push(path);
                paths.extend(self.checkouts.get(path).map(|checkout| &checkout.git.path));
            }
        } else {
            paths.extend(self.places().map(|(path, _)| path));
            paths.extend(roots.iter().map(|(_, resolved, _)| resolved));
        }
        mounts.identify(paths).await
    }

    pub fn check_mounts(&mut self, mounts: &Mounts) {
        self.missing = self
            .places()
            .filter(|(_, disk)| !mounts.entries.contains_key(&disk.point))
            .map(|(_, disk)| disk.point.clone())
            .collect();
    }

    pub fn replaced_at(&self, path: &str, mounts: &Mounts, read: &HashSet<&str>) -> bool {
        let Some(disk) = self.checkouts.get(path).map(|checkout| &checkout.disk) else {
            return false;
        };
        let Some(suffix) = path.strip_prefix(&disk.point) else {
            return false;
        };
        !self.pending.contains_key(path)
            && disk.away(mounts)
            && mounts.volumes.iter().any(|(other, id)| {
                if disk.volume.as_ref() != Some(id) || &disk.point == other {
                    return false;
                }
                let candidate = format!("{other}{suffix}");
                read.contains(candidate.as_str())
                    && mounts.holding(&candidate) == Some(other.as_str())
            })
    }

    pub fn resolved_folder(&self, name: &str) -> Option<&String> {
        self.folders.get(name).map(|folder| &folder.path)
    }

    pub fn under_missing_mount(&self, path: &str) -> bool {
        self.missing
            .iter()
            .any(|point| paths::is_within(path, point))
    }

    pub fn away(&self, path: &str, mounts: &Mounts) -> bool {
        self.checkouts
            .get(path)
            .into_iter()
            .chain(self.pending.get(path).into_iter().flatten())
            .any(|checkout| checkout.disk.away(mounts) || checkout.git.disk.away(mounts))
    }

    pub fn folder_away(&self, name: &str, mounts: &Mounts) -> bool {
        self.folders
            .get(name)
            .is_some_and(|folder| folder.disk.away(mounts))
    }

    fn destination_available(&self, path: &str, mounts: &Mounts) -> bool {
        !self.under_missing_mount(path)
            && !self
                .folders
                .values()
                .any(|folder| paths::is_within(path, &folder.path) && folder.disk.away(mounts))
    }

    pub fn changed(&self, before: &Mounts, after: &Mounts) -> bool {
        before.entries != after.entries
            && (!self.missing.is_empty()
                || self.places().any(|(path, disk)| {
                    let owner = |table: &Mounts| {
                        table
                            .holding(path)
                            .map(|point| (point.to_string(), table.entries[point].clone()))
                    };
                    disk.away(before) || owner(before) != owner(after)
                }))
    }

    pub fn unavailable(&self, mounts: &Mounts, silent: &[String]) -> Vec<String> {
        let blocked = |path: &str| silent.iter().any(|folder| paths::is_within(path, folder));
        self.checkouts
            .iter()
            .filter(|(path, checkout)| {
                self.away(path, mounts) || blocked(path) || blocked(checkout.common())
            })
            .map(|(path, _)| path.clone())
            .collect()
    }
}

pub async fn destinations_available(destinations: &[&str]) -> bool {
    let Ok(mut inventory) = Inventory::load().await else {
        return false;
    };
    if inventory.checkouts.is_empty() && inventory.folders.is_empty() {
        return true;
    }
    let mut targets = Vec::new();
    for &path in destinations {
        let expanded = crate::discovery::root_path(path);
        let Ok(Ok(resolved)) = ask(&expanded.clone(), move || {
            paths::resolve_existing(&paths::dirname(&expanded))
                .map(|parent| paths::join(&parent, &paths::basename(&expanded)))
        })
        .await
        else {
            return false;
        };
        targets.push((path, resolved));
    }
    let Ok(mounts) = Mounts::read().await else {
        return false;
    };
    #[cfg(target_os = "macos")]
    let mounts = mounts
        .identify(
            targets
                .iter()
                .flat_map(|(name, resolved)| {
                    std::iter::once(resolved).chain(inventory.resolved_folder(name))
                })
                .collect(),
        )
        .await;
    inventory.check_mounts(&mounts);
    targets.iter().all(|(path, resolved)| {
        !inventory.folder_away(path, &mounts) && inventory.destination_available(resolved, &mounts)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mounted(points: &[(&str, &str)]) -> Mounts {
        Mounts {
            entries: points
                .iter()
                .map(|(point, id)| (point.to_string(), id.to_string()))
                .collect(),
            volumes: points
                .iter()
                .map(|(point, id)| (point.to_string(), id.to_string()))
                .collect(),
        }
    }

    #[test]
    fn a_missing_mount_survives_restart_but_a_missing_folder_is_not_a_missing_mount() {
        let attached = mounted(&[("/", "1"), ("/mnt/work", "2")]);
        let detached = mounted(&[("/", "1")]);
        let mut known = Inventory::default();
        for path in ["/mnt/work/shop", "/mnt/workshop", "/mnt/work/archive/shop"] {
            let dir = paths::join(path, ".git");
            known.remember(path, &dir, &attached);
        }
        let mut restarted: Inventory =
            serde_json::from_slice(&serde_json::to_vec(&known).unwrap()).unwrap();
        restarted.check_mounts(&detached);
        assert!(restarted.under_missing_mount("/mnt/work/archive"));
        assert!(!restarted.under_missing_mount("/mnt/workshop"));
        assert_eq!(
            restarted.unavailable(&detached, &[]),
            ["/mnt/work/archive/shop", "/mnt/work/shop"]
        );
        assert!(restarted.unavailable(&attached, &[]).is_empty());
        let replacement = mounted(&[("/", "1"), ("/mnt/work", "3")]);
        assert!(known.changed(&attached, &replacement));
        assert!(known.changed(&detached, &replacement));
        known.check_mounts(&replacement);
        assert_eq!(
            known.unavailable(&replacement, &[]),
            ["/mnt/work/archive/shop", "/mnt/work/shop"]
        );
    }
    #[test]
    fn a_reused_mount_name_does_not_lose_a_linked_checkout_or_retire_an_unread_move() {
        let attached = mounted(&[("/", "local"), ("/disk", "original")]);
        let mut swapped = mounted(&[("/", "local"), ("/disk", "new"), ("/other", "original")]);
        swapped.entries.insert("/disk".into(), "original".into());
        let mut inventory = Inventory::default();
        for path in ["/disk/main", "/local/linked"] {
            inventory.remember(path, "/disk/main/.git", &attached);
        }
        inventory.set_folders(
            BTreeMap::from([("/disk".into(), "/disk".into())]),
            &attached,
        );
        inventory.check_mounts(&swapped);
        assert_eq!(
            inventory.unavailable(&swapped, &[]),
            ["/disk/main", "/local/linked"]
        );
        assert!(!inventory.replaced_at("/disk/main", &swapped, &HashSet::new()));
        assert!(inventory.replaced_at("/disk/main", &swapped, &HashSet::from(["/other/main"])));
        assert!(inventory.away("/disk/main", &swapped));
        assert!(!inventory.destination_available("/disk/new", &swapped));
        assert!(inventory.destination_available("/local/new", &swapped));
        let acknowledged = inventory.clone();
        inventory.remember("/disk/main", "/disk/main/.git", &swapped);
        inventory.remember("/disk/extra", "/disk/extra/.git", &swapped);
        let pending = acknowledged.before_report(&inventory);
        let restarted: Inventory =
            serde_json::from_slice(&serde_json::to_vec(&pending).unwrap()).unwrap();
        assert_eq!(
            restarted.unavailable(&swapped, &[]),
            ["/disk/main", "/local/linked"]
        );
        assert_eq!(
            restarted.unavailable(&attached, &[]),
            ["/disk/extra", "/disk/main"]
        );
        let mut confirmed = restarted;
        confirmed.remember("/disk/main", "/disk/main/.git", &attached);
        assert_eq!(confirmed.unavailable(&attached, &[]), ["/disk/extra"]);
        assert_eq!(inventory.unavailable(&swapped, &[]), ["/local/linked"]);
        assert_eq!(
            inventory.unavailable(&attached, &[]),
            ["/disk/extra", "/disk/main"]
        );
    }
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn bind_mounts_of_different_subtrees_cannot_replace_each_other() {
        let mounted_at = |point: &str, subtree: &str| {
            let mut mounts = mounted(&[("/", "local")]);
            let line = format!("42 1 8:17 {subtree} {point} rw - ext4 /dev/test rw");
            mounts.add_mount(
                crate::disks::parse_mount(&line).unwrap(),
                &BTreeMap::from([("/dev/test".into(), "same".into())]),
            );
            mounts
        };
        let mut inventory = Inventory::default();
        inventory.remember("/old/shop", "/old/shop/.git", &mounted_at("/old", "/first"));
        let read = HashSet::from(["/new/shop"]);
        assert!(!inventory.replaced_at("/old/shop", &mounted_at("/new", "/second"), &read));
        assert!(inventory.replaced_at("/old/shop", &mounted_at("/new", "/first"), &read));
    }
}
