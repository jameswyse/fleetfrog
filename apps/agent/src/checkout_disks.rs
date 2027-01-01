use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::config::config_directory;
use crate::files::replace_private;
use crate::git::CheckoutLocation;
use crate::paths;
use crate::silent_drives::{Steps, ask, ask_in_steps};

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Mounts {
    entries: BTreeMap<String, String>,
    volumes: BTreeMap<String, String>,
    subtrees: BTreeMap<String, String>,
}

#[cfg(test)]
static PRETEND_MOUNTS: std::sync::Mutex<std::collections::BTreeSet<String>> =
    std::sync::Mutex::new(std::collections::BTreeSet::new());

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
    let entries = crate::disks::mac::mounted_volumes()?
        .into_iter()
        .map(|volume| (volume.point, volume.source))
        .collect();
    Some(Mounts {
        entries,
        ..Mounts::default()
    })
}

#[cfg(not(target_os = "macos"))]
fn read_mounts() -> Option<Mounts> {
    let text = std::fs::read("/proc/self/mountinfo").ok()?;
    Some(parse_table(
        &String::from_utf8_lossy(&text),
        Path::new("/dev"),
    ))
}

#[cfg(not(target_os = "macos"))]
fn parse_table(text: &str, devices: &Path) -> Mounts {
    let uuids: BTreeMap<_, _> = std::fs::read_dir(devices.join("disk/by-uuid"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|link| {
            Some((
                link.path().canonicalize().ok()?,
                link.file_name().to_str()?.to_string(),
            ))
        })
        .collect();
    let mut mounts = Mounts::default();
    let mut table = crate::disks::parse_mounts(text);
    table.sort_unstable_by(|a, b| a.point.cmp(&b.point));
    for stack in table.chunk_by(|a, b| a.point == b.point) {
        let point = &stack[0].point;
        let parent = mounts.holding(point).map(|path| &mounts.entries[path]);
        let Some(mut mount) = stack.iter().find(|mount| {
            parent.map_or_else(
                || !stack.iter().any(|other| other.id == mount.parent),
                |visible| &mount.parent == visible,
            )
        }) else {
            continue;
        };
        while let Some(next) = stack.iter().find(|next| next.parent == mount.id) {
            mount = next;
        }
        let identity = match mount.kind.as_str() {
            "nfs" | "nfs4" | "cifs" | "smb3" | "zfs" | "fuse.sshfs" => {
                Some(format!("{}\0{}", mount.kind, mount.source))
            }
            _ => mount.source.strip_prefix("/dev/").and_then(|name| {
                let device = devices.join(name).canonicalize().ok()?;
                uuids.get(&device).cloned()
            }),
        };
        if let Some(id) = identity {
            mounts.volumes.insert(mount.point.clone(), id);
        }
        if mount.subtree != "/" {
            mounts
                .subtrees
                .insert(mount.point.clone(), mount.subtree.clone());
        }
        mounts.entries.insert(mount.point.clone(), mount.id.clone());
    }
    mounts
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct NetworkShare {
    pub point: String,
    pub source: String,
    pub subtree: Option<String>,
}

pub(crate) fn network_share(path: &str) -> Option<NetworkShare> {
    read_mounts()?.network_share(path)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ClosedFolders {
    Refused,
    Skipped,
}

fn other_filesystems_in(
    folder: &str,
    closed: ClosedFolders,
    steps: &Steps,
) -> std::io::Result<Vec<String>> {
    use std::io::ErrorKind::{NotFound, PermissionDenied};
    use std::os::unix::fs::MetadataExt;

    let device = match std::fs::symlink_metadata(folder) {
        Err(error) if error.kind() == NotFound => return Ok(Vec::new()),
        found => found?.dev(),
    };
    let mut pending = vec![std::path::PathBuf::from(folder)];
    let mut found = Vec::new();
    if std::fs::symlink_metadata(paths::dirname(folder))?.dev() != device {
        found.push(folder.to_owned());
    }
    let mut unreadable = None;

    while let Some(directory) = pending.pop() {
        steps.advance();
        let mut look_inside = || -> std::io::Result<()> {
            for entry in std::fs::read_dir(&directory)? {
                let entry = entry?;
                steps.advance();
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                match entry.metadata() {
                    Ok(info) if info.dev() == device => pending.push(entry.path()),
                    Ok(_) => found.push(entry.path().to_string_lossy().into_owned()),
                    Err(error) if error.kind() == NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        };
        if let Err(error) = look_inside()
            && error.kind() != NotFound
            && (closed == ClosedFolders::Refused || error.kind() != PermissionDenied)
        {
            unreadable.get_or_insert(error);
        }
    }

    match unreadable {
        Some(error) if found.is_empty() => Err(error),
        _ => Ok(found),
    }
}

impl Mounts {
    fn network_share(&self, path: &str) -> Option<NetworkShare> {
        let point = self.holding(path)?;
        #[cfg(target_os = "macos")]
        let source = self
            .entries
            .get(point)
            .filter(|source| source.contains(":/"))?;
        #[cfg(not(target_os = "macos"))]
        let source = self
            .volumes
            .get(point)
            .filter(|source| matches!(source.split_once('\0'), Some(("nfs" | "nfs4", _))))?;
        Some(NetworkShare {
            point: point.to_owned(),
            source: source.clone(),
            subtree: self.subtrees.get(point).cloned(),
        })
    }

    pub fn mounted_under(&self, path: &str) -> Option<&str> {
        self.entries
            .keys()
            .find(|point| paths::is_within(point, path))
            .map(String::as_str)
    }

    pub async fn refuse_under(path: &str) -> Result<(), String> {
        match Self::under(path, ClosedFolders::Refused).await?.first() {
            Some(mount) => Err(format!(
                "A filesystem is mounted at {mount}. Unmount it before removing this folder."
            )),
            None => Ok(()),
        }
    }

    pub async fn under(path: &str, closed: ClosedFolders) -> Result<Vec<String>, String> {
        let folder = path.to_owned();
        let resolved = match ask(path, move || paths::resolve_existing(&folder))
            .await
            .map_err(|_| crate::silent_drives::NOT_ANSWERING.to_owned())?
        {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            result => result
                .map_err(|error| format!("Couldn't check {path} for mounted disks. {error}"))?,
        };

        Self::read().await?.points_under(&resolved, closed).await
    }

    async fn points_under(
        &self,
        folder: &str,
        closed: ClosedFolders,
    ) -> Result<Vec<String>, String> {
        let listed: Vec<String> = self
            .entries
            .keys()
            .filter(|point| paths::is_within(point, folder))
            .cloned()
            .collect();
        let list_follows_moved_folders = cfg!(not(target_os = "macos"));

        if list_follows_moved_folders || !listed.is_empty() {
            return Ok(listed);
        }

        let root = folder.to_owned();
        ask_in_steps(folder, move |steps| {
            other_filesystems_in(&root, closed, steps)
        })
        .await
        .map_err(|_| crate::silent_drives::NOT_ANSWERING.to_owned())?
        .map_err(|error| format!("Couldn't check {folder} for mounted disks. {error}"))
    }

    pub async fn read() -> Result<Self, String> {
        let mounts = ask("mount table", read_mounts).await.ok().flatten();
        #[cfg(test)]
        let mounts = mounts.map(Self::with_pretend_mounts);

        mounts
            .filter(|mounts| mounts.entries.contains_key("/"))
            .ok_or_else(|| "Couldn't read the list of mounted disks.".into())
    }

    #[cfg(test)]
    pub fn pretend(point: &str, mounted: bool) {
        let mut points = PRETEND_MOUNTS.lock().unwrap();

        if mounted {
            points.insert(point.to_owned());
        } else {
            points.remove(point);
        }
    }

    #[cfg(test)]
    fn with_pretend_mounts(mut self) -> Self {
        let points = PRETEND_MOUNTS.lock().unwrap();

        self.entries
            .extend(points.iter().map(|point| (point.clone(), point.clone())));
        self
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

    fn owner(&self, path: &str) -> Option<(&str, &str, Option<&String>, Option<&String>)> {
        let point = self.holding(path)?;
        let volume = if cfg!(target_os = "macos") {
            None
        } else {
            self.volumes.get(point)
        };
        Some((
            point,
            &self.entries[point],
            self.subtrees.get(point),
            volume,
        ))
    }

    pub fn mounted_between(&self, folder: &str, path: &str) -> bool {
        self.holding(path)
            .is_some_and(|mount| mount != folder && paths::is_within(mount, folder))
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    subtree: Option<String>,
}

impl Disk {
    fn at(path: &str, mounts: &Mounts) -> Self {
        let point = mounts.holding(path).unwrap_or("/");
        Self {
            point: point.to_owned(),
            volume: mounts.volumes.get(point).cloned(),
            subtree: mounts.subtrees.get(point).cloned(),
        }
    }

    fn remounted_paths<'a>(
        &'a self,
        path: &'a str,
        mounts: &'a Mounts,
    ) -> impl Iterator<Item = (String, bool)> + 'a {
        let on_disk = Path::new(path)
            .strip_prefix(&self.point)
            .ok()
            .map(|relative| Path::new(self.subtree.as_deref().unwrap_or("/")).join(relative));
        mounts.entries.keys().filter_map(move |other| {
            let identities = self.volume.as_ref().zip(mounts.volumes.get(other));
            if identities.is_some_and(|(old, new)| old != new) {
                return None;
            }
            let root = mounts.subtrees.get(other).map_or("/", String::as_str);
            let relative = on_disk.as_ref()?.strip_prefix(root).ok()?.to_str()?;
            let candidate = paths::join(other, relative);
            (candidate != path && mounts.holding(&candidate) == Some(other.as_str()))
                .then_some((candidate, identities.is_some()))
        })
    }

    fn away(&self, path: &str, mounts: &Mounts) -> bool {
        mounts.holding(path) != Some(self.point.as_str())
            || mounts.subtrees.get(&self.point) != self.subtree.as_ref()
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

    pub fn folder_unmounted(&self, name: &str, replacement: Option<&str>) -> bool {
        self.folders.get(name).is_some_and(|folder| {
            self.missing.contains(&folder.disk.point)
                && replacement.is_none_or(|path| self.under_missing_mount(path))
        })
    }

    pub fn remember_folder(&mut self, name: &str, path: &str, mounts: &Mounts) {
        self.folders
            .insert(name.to_owned(), Folder::new(path, mounts));
    }

    pub fn knows_under(&self, directory: &str) -> bool {
        self.places()
            .any(|(path, _)| paths::is_within(path, directory))
    }

    pub fn prune(&mut self, roots: &[String]) {
        self.folders.retain(|name, _| roots.contains(name));
    }

    pub fn saved_checkouts(&self) -> impl Iterator<Item = (&String, &SavedCheckout)> {
        self.checkouts.iter().chain(
            self.pending.iter().flat_map(|(path, candidates)| {
                candidates.iter().map(move |checkout| (path, checkout))
            }),
        )
    }

    fn places(&self) -> impl Iterator<Item = (&String, &Disk)> {
        self.saved_checkouts()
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
        self.missing = self.missing_mounts(mounts);
    }

    pub fn missing_mounts(&self, mounts: &Mounts) -> HashSet<String> {
        self.places()
            .filter(|(_, disk)| !mounts.entries.contains_key(&disk.point))
            .map(|(_, disk)| disk.point.clone())
            .collect()
    }

    pub fn replaced_at(&self, path: &str, mounts: &Mounts, read: &HashSet<&str>) -> bool {
        let Some(saved) = self.checkouts.get(path) else {
            return false;
        };
        !self.pending.contains_key(path)
            && saved.disk.away(path, mounts)
            && saved
                .disk
                .remounted_paths(path, mounts)
                .any(|(candidate, confirmed)| confirmed && read.contains(candidate.as_str()))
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
            .any(|checkout| {
                checkout.disk.away(path, mounts)
                    || checkout.git.disk.away(checkout.common(), mounts)
            })
    }

    pub fn folder_away(&self, name: &str, mounts: &Mounts) -> bool {
        self.folders
            .get(name)
            .is_some_and(|folder| folder.disk.away(&folder.path, mounts))
    }

    fn enclosing_folders<'a>(&'a self, path: &'a str) -> impl Iterator<Item = &'a Folder> {
        self.folders
            .values()
            .filter(move |folder| paths::is_within(path, &folder.path))
    }

    #[cfg(any(target_os = "macos", test))]
    fn destination_paths<'a>(&'a self, targets: &'a [(&str, String)]) -> Vec<&'a String> {
        targets
            .iter()
            .flat_map(|(name, resolved)| {
                std::iter::once(resolved)
                    .chain(self.resolved_folder(name))
                    .chain(self.enclosing_folders(resolved).map(|folder| &folder.path))
            })
            .collect()
    }

    fn destination_available(&self, path: &str, mounts: &Mounts) -> bool {
        !self.under_missing_mount(path)
            && !self
                .enclosing_folders(path)
                .any(|folder| folder.disk.away(&folder.path, mounts))
    }

    pub fn changed(&self, before: &Mounts, after: &Mounts) -> bool {
        (before.entries != after.entries
            || before.subtrees != after.subtrees
            || !cfg!(target_os = "macos") && before.volumes != after.volumes)
            && (!self.missing.is_empty()
                || self.places().any(|(path, disk)| {
                    disk.away(path, before) || before.owner(path) != after.owner(path)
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
    let mounts = mounts.identify(inventory.destination_paths(&targets)).await;
    inventory.check_mounts(&mounts);
    targets.iter().all(|(path, resolved)| {
        !inventory.folder_away(path, &mounts) && inventory.destination_available(resolved, &mounts)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn a_folder_that_is_itself_a_mount_is_found_without_the_mount_list() {
        let found =
            other_filesystems_in("/dev", ClosedFolders::Refused, &Steps::default()).unwrap();

        assert_eq!(found.first().map(String::as_str), Some("/dev"));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_drive_listed_at_the_path_its_folder_moved_from_is_still_found() {
        let home = crate::test_support::Sandbox::new();
        let (image, moved) = (home.path("drive.dmg"), home.path("trash/repo/data"));
        let hdiutil = |args: &[&str]| {
            let output = std::process::Command::new("hdiutil")
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{args:?}: {output:?}");
        };
        std::fs::create_dir_all(&moved).unwrap();
        hdiutil(&["create", "-size", "5m", "-fs", "HFS+", &image]);
        hdiutil(&["attach", "-nobrowse", "-mountpoint", &moved, &image]);
        let stale = mounted(&[("/", "disk"), (&home.path("repo/data"), "drive")]);

        let found = stale
            .points_under(&home.path("trash"), ClosedFolders::Refused)
            .await;

        hdiutil(&["detach", "-force", &moved]);
        assert_eq!(found, Ok(vec![moved]));
    }

    #[test]
    fn a_folder_that_cannot_be_read_is_refused_unless_the_caller_skips_it() {
        use std::os::unix::fs::PermissionsExt;
        let home = crate::test_support::Sandbox::new();
        let closed = home.path("folder/closed");
        std::fs::create_dir_all(&closed).unwrap();
        let permit = |mode| std::fs::set_permissions(&closed, PermissionsExt::from_mode(mode));
        permit(0o000).unwrap();
        let readable_anyway = std::fs::read_dir(&closed).is_ok();

        let look = |closed| other_filesystems_in(&home.path("folder"), closed, &Steps::default());
        let (refused, skipped) = (look(ClosedFolders::Refused), look(ClosedFolders::Skipped));

        permit(0o700).unwrap();
        assert_eq!(refused.is_ok(), readable_anyway);
        assert_eq!(skipped.unwrap(), Vec::<String>::new());
    }

    #[test]
    fn a_folder_that_is_gone_holds_no_other_filesystem() {
        assert_eq!(
            other_filesystems_in("/no/such/folder", ClosedFolders::Refused, &Steps::default())
                .unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_mount_inside_a_checkout_includes_bind_mounts_on_the_same_disk() {
        let mounts = mounted(&[("/", "disk"), ("/app/target", "disk"), ("/app2", "other")]);
        assert_eq!(mounts.mounted_under("/app"), Some("/app/target"));
        assert_eq!(mounts.mounted_under("/app/target"), Some("/app/target"));
        assert_eq!(mounts.mounted_under("/app/src"), None);
        assert_eq!(mounts.mounted_under("/ap"), None);
    }

    fn mounted(points: &[(&str, &str)]) -> Mounts {
        Mounts {
            entries: points
                .iter()
                .map(|(point, id)| (point.to_string(), id.to_string()))
                .collect(),
            subtrees: BTreeMap::new(),
            volumes: points
                .iter()
                .map(|(point, id)| (point.to_string(), id.to_string()))
                .collect(),
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn network_shares_use_the_server_and_export_on_mac() {
        let mounts = mounted(&[("/", "/dev/disk1"), ("/Volumes/Data", "server:/data")]);
        let share = mounts.network_share("/Volumes/Data/Projects").unwrap();
        assert_eq!(share.source, "server:/data");
        assert_eq!(share.point, "/Volumes/Data");
        assert!(mounts.network_share("/Users/Projects").is_none());
    }

    #[test]
    fn nested_destinations_check_the_enclosing_volume_but_skip_unrelated_folders() {
        let mut mounts = mounted(&[
            ("/", "local"),
            ("/work", "outer"),
            ("/work/projects/shared", "inner"),
            ("/other", "unrelated"),
        ]);
        let mut known = Inventory::default();
        known.remember_folder("~/code", "/work/projects", &mounts);
        known.remember_folder("/other", "/other", &mounts);
        let target = "/work/projects/shared/shop";
        let targets = [(target, target.to_owned())];
        let points: BTreeSet<_> = known
            .destination_paths(&targets)
            .into_iter()
            .map(|path| mounts.holding(path).unwrap().to_owned())
            .collect();
        mounts.volumes.retain(|point, _| points.contains(point));
        assert_eq!(
            points,
            BTreeSet::from(["/work".to_owned(), "/work/projects/shared".to_owned()])
        );
        assert!(known.destination_available(target, &mounts));
        mounts.volumes.insert("/work".into(), "replacement".into());
        assert!(!known.destination_available(target, &mounts));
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
        assert!(restarted.missing_mounts(&attached).is_empty());
        assert_eq!(
            restarted.missing_mounts(&detached),
            HashSet::from(["/mnt/work".to_string()])
        );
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
        inventory.remember_folder("/disk", "/disk", &attached);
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
        assert!(!inventory.folder_unmounted("/disk", None));
        inventory.remember_folder("/disk", "/disk", &swapped);
        assert!(inventory.destination_available("/disk/new", &swapped));
        assert!(inventory.away("/disk/main", &swapped));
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
    #[cfg(target_os = "linux")]
    fn mapped_device() -> crate::test_support::Sandbox {
        let dev = crate::test_support::Sandbox::new();
        std::fs::create_dir_all(dev.path("disk/by-uuid")).unwrap();
        std::fs::create_dir(dev.path("mapper")).unwrap();
        std::fs::write(dev.path("dm-0"), "").unwrap();
        std::os::unix::fs::symlink("../../dm-0", dev.path("disk/by-uuid/uuid")).unwrap();
        std::os::unix::fs::symlink("../dm-0", dev.path("mapper/data")).unwrap();
        dev
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bind_mounts_of_different_subtrees_cannot_replace_each_other() {
        let dev = mapped_device();
        let mounted_at = |point: &str, subtree: &str| {
            let line = format!("42 1 8:17 {subtree} {point} rw - ext4 /dev/dm-0 rw");
            parse_table(&line, Path::new(&dev.path("")))
        };
        let mut inventory = Inventory::default();
        inventory.remember("/old/shop", "/old/shop/.git", &mounted_at("/old", "/first"));
        let read = HashSet::from(["/new/shop"]);
        assert!(!inventory.replaced_at("/old/shop", &mounted_at("/new", "/second"), &read));
        assert!(inventory.replaced_at("/old/shop", &mounted_at("/new", "/first"), &read));
        assert!(inventory.replaced_at(
            "/old/shop",
            &mounted_at("/old", "/"),
            &HashSet::from(["/old/first/shop"])
        ));
        assert!(inventory.replaced_at(
            "/old/shop",
            &mounted_at("/new", "/"),
            &HashSet::from(["/new/first/shop"])
        ));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_bind_mount_without_a_uuid_can_still_hide_the_previous_subtree() {
        let dev = crate::test_support::Sandbox::new();
        let table = |id, point: &str, subtree: &str| {
            parse_table(
                &format!("{id} 1 8:17 {subtree} {point} rw - ext4 /dev/a rw"),
                Path::new(&dev.path("")),
            )
        };
        for (first, replacement) in [
            ("/projects", "/empty"),
            ("/", "/projects"),
            ("/projects", "/"),
        ] {
            let mut known = Inventory::default();
            known.remember("/data/shop", "/data/shop/.git", &table(42, "/data", first));
            assert!(!known.away("/data/shop", &table(76, "/data", first)));
            assert!(known.away("/data/shop", &table(76, "/data", replacement)));
            assert!(known.changed(&table(42, "/data", first), &table(42, "/data", replacement)));
            assert!(!known.replaced_at(
                "/data/shop",
                &table(76, "/other", first),
                &HashSet::from(["/other/shop"])
            ));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_mapped_device_keeps_its_uuid_across_a_restart() {
        let dev = mapped_device();
        let table = |id| {
            parse_table(
                &format!("{id} 1 253:0 / /home rw - ext4 /dev/mapper/data rw"),
                Path::new(&dev.path("")),
            )
        };
        let mut known = Inventory::default();
        known.remember_folder("/home", "/home", &table(42));
        let restarted: Inventory =
            serde_json::from_slice(&serde_json::to_vec(&known).unwrap()).unwrap();
        assert!(!restarted.folder_away("/home", &table(76)));
        assert!(restarted.destination_available("/home/new", &table(76)));
        assert_eq!(table(76).volumes["/home"], "uuid");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_mount_without_a_uuid_does_not_remember_a_boot_specific_id() {
        let dev = crate::test_support::Sandbox::new();
        let table = |id| {
            parse_table(
                &format!("{id} 1 0:17 / /data rw - tmpfs tmpfs rw"),
                Path::new(&dev.path("")),
            )
        };
        let mut known = Inventory::default();
        known.remember("/data/repo", "/data/repo/.git", &table(12));
        let restarted: Inventory =
            serde_json::from_slice(&serde_json::to_vec(&known).unwrap()).unwrap();
        assert!(!restarted.away("/data/repo", &table(76)));
        assert!(restarted.away("/data/repo", &Mounts::default()));
        assert!(table(76).volumes.is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_malformed_mount_does_not_hide_other_mounts() {
        let dev = crate::test_support::Sandbox::new();
        let mounts = parse_table(
            "2 1 8:1 / / rw - ext4 /dev/a rw\ninvalid\n3 2 8:2 / /data rw - ext4 /dev/b rw",
            Path::new(&dev.path("")),
        );
        assert_eq!(mounts.holding("/data/site"), Some("/data"));
    }

    #[test]
    fn a_mount_over_a_checkout_or_its_git_directory_hides_the_old_reading() {
        let original = mounted(&[("/", "local")]);
        let covering = mounted(&[("/", "local"), ("/work", "other")]);
        let mut inventory = Inventory::default();
        inventory.remember("/work/shop", "/work/shop/.git", &original);
        inventory.remember("/linked", "/work/shop/.git", &original);
        assert_eq!(
            inventory.unavailable(&covering, &[]),
            ["/linked", "/work/shop"]
        );
        assert!(inventory.unavailable(&original, &[]).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_mount_on_top_of_another_does_not_inherit_its_uuid() {
        let dev = mapped_device();
        let devices = dev.path("");
        let disk = "42 1 253:0 / /data rw - ext4 /dev/mapper/data rw";
        let mut inventory = Inventory::default();
        inventory.remember(
            "/data/shop",
            "/data/shop/.git",
            &parse_table(disk, Path::new(&devices)),
        );
        let stacked = parse_table(
            &format!("{disk}\n43 42 0:7 / /data rw - tmpfs tmpfs rw"),
            Path::new(&devices),
        );
        assert!(inventory.away("/data/shop", &stacked));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_mount_over_the_parent_hides_the_old_child_mount() {
        let dev = crate::test_support::Sandbox::new();
        let devices = dev.path("");
        let first =
            "42 1 0:4 / /data rw - tmpfs tmpfs rw\n43 42 0:7 / /data/child rw - tmpfs tmpfs rw";
        let mut inventory = Inventory::default();
        inventory.remember(
            "/data/child/shop",
            "/data/child/shop/.git",
            &parse_table(first, Path::new(&devices)),
        );
        let cover = "44 42 0:9 / /data rw - tmpfs tmpfs rw";
        for table in [format!("{first}\n{cover}"), format!("{cover}\n{first}")] {
            let stacked = parse_table(&table, Path::new(&devices));
            assert!(inventory.away("/data/child/shop", &stacked));
            assert_eq!(stacked.entries["/data"], "44");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_replacement_network_share_or_dataset_keeps_the_old_reading() {
        let dev = crate::test_support::Sandbox::new();
        for (kind, first, other) in [
            ("nfs4", "server:/first", "server:/second"),
            ("zfs", "tank/first", "tank/second"),
            ("fuse.sshfs", "guest@server:/first", "guest@server:/second"),
        ] {
            let table = |source: &str| {
                parse_table(
                    &format!("18 1 0:7 / /data rw - {kind} {source} rw"),
                    Path::new(&dev.path("")),
                )
            };
            if kind == "nfs4" {
                let share = table(first).network_share("/data/shop");
                assert!(share.is_some());
                assert_ne!(share, table(other).network_share("/data/shop"));
            }
            let mut inventory = Inventory::default();
            inventory.remember("/data/shop", "/data/shop/.git", &table(first));
            assert!(inventory.away("/data/shop", &table(other)), "{kind}");
            if kind == "nfs4" {
                let ssh = parse_table(
                    &format!("18 1 0:7 / /data rw - fuse.sshfs {first} rw"),
                    Path::new(&dev.path("")),
                );
                assert!(inventory.away("/data/shop", &ssh));
            }
        }
    }
}
