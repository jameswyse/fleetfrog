use std::cmp::Reverse;
use std::collections::HashSet;
use std::io::ErrorKind;
use std::ops::ControlFlow;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::listing::{Entry, Folder};
use super::walk::{Stopped, Walk};
use crate::disks::HomeDisk;
use crate::protocol::{LargeItem, LargeItemKind, LargeItems};

const MINIMUM_BYTES: u64 = 1_000_000_000;
const MAXIMUM_ITEMS: usize = 10;

const FOLDERS_OF_APPS: &[&str] = &[
    ".cache",
    ".config",
    ".local",
    ".local/share",
    ".local/state",
    ".var",
    ".var/app",
    "snap",
];

const MAC_LIBRARY: &str = "Library";
const MAC_CACHES: &str = "Library/Caches";
const MAC_LIBRARY_WITHOUT_PROMPTS: &[&str] = &[
    MAC_CACHES,
    "Library/Android",
    "Library/Developer",
    "Library/Logs",
];
const MAC_FOLDERS_THAT_PROMPT: &[&str] = &[
    ".Trash",
    "Desktop",
    "Documents",
    "Downloads",
    "Movies",
    "Music",
    "Pictures",
    "Public",
    "Library/Caches/CloudKit",
    "Library/Caches/FamilyCircle",
    "Library/Caches/familycircled",
];
const MAC_LIBRARIES_THAT_PROMPT: &[&str] = &["photoslibrary", "musiclibrary", "tvlibrary"];

pub struct Places {
    starts: Vec<(PathBuf, LargeItemKind)>,
    folders_of_apps: HashSet<PathBuf>,
    skipped: HashSet<PathBuf>,
    mac_caches: Option<PathBuf>,
    minimum_bytes: u64,
}

impl Places {
    pub fn on(disk: &HomeDisk, private: Vec<PathBuf>) -> Option<Places> {
        disk.may_walk_home().then(|| {
            let temporary = temporary_folders()
                .into_iter()
                .filter_map(|folder| folder.canonicalize().ok())
                .filter(|folder| disk.holds(folder));

            Places::new(
                &disk.home,
                temporary,
                disk.mount_points(),
                private,
                cfg!(target_os = "macos"),
                MINIMUM_BYTES,
            )
        })
    }

    pub fn new(
        home: &Path,
        temporary: impl IntoIterator<Item = PathBuf>,
        mount_points: HashSet<PathBuf>,
        private: Vec<PathBuf>,
        mac: bool,
        minimum_bytes: u64,
    ) -> Places {
        let below_home = |folders: &[&str]| -> HashSet<PathBuf> {
            folders.iter().map(|folder| home.join(folder)).collect()
        };
        let mut starts = vec![(home.to_path_buf(), LargeItemKind::Folder)];
        let mut skipped = mount_points;

        if mac {
            skipped.extend(below_home(MAC_FOLDERS_THAT_PROMPT));
            skipped.insert(home.join(MAC_LIBRARY));
            starts.extend(
                MAC_LIBRARY_WITHOUT_PROMPTS
                    .iter()
                    .map(|folder| home.join(folder))
                    .filter(|folder| {
                        !skipped.contains(folder)
                            && folder
                                .canonicalize()
                                .is_ok_and(|resolved| resolved == *folder)
                    })
                    .map(|folder| (folder, LargeItemKind::Folder)),
            );
        }

        for folder in temporary {
            if starts.iter().all(|(start, _)| *start != folder) {
                starts.push((folder, LargeItemKind::Temporary));
            }
        }

        starts.retain(|(start, _)| !private.iter().any(|folder| start.starts_with(folder)));
        skipped.extend(private);

        Places {
            starts,
            folders_of_apps: below_home(FOLDERS_OF_APPS),
            skipped,
            mac_caches: mac.then(|| home.join(MAC_CACHES)),
            minimum_bytes,
        }
    }

    fn starts_at(&self, path: &Path) -> bool {
        self.starts.iter().any(|(start, _)| start == path)
    }

    fn skips(&self, path: &Path) -> bool {
        self.skipped.contains(path)
            || self.mac_caches.as_ref().is_some_and(|caches| {
                let is_apples = path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("com.apple."));
                let is_media_library = path.extension().is_some_and(|extension| {
                    MAC_LIBRARIES_THAT_PROMPT
                        .iter()
                        .any(|library| extension.eq_ignore_ascii_case(library))
                });

                is_media_library || (is_apples && path.parent() == Some(caches))
            })
    }
}

#[cfg(not(target_os = "macos"))]
fn temporary_folders() -> Vec<PathBuf> {
    vec!["/tmp".into(), "/var/tmp".into()]
}

#[cfg(target_os = "macos")]
fn temporary_folders() -> Vec<PathBuf> {
    let mut folders = vec!["/private/tmp".into(), "/private/var/tmp".into()];
    let mut buffer = [0_u8; libc::PATH_MAX as usize];
    let length = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
        )
    };
    let own = std::ffi::CStr::from_bytes_until_nul(&buffer)
        .ok()
        .filter(|_| length > 0)
        .and_then(|folder| Path::new(folder.to_str().ok()?).parent());

    if let Some(own) = own {
        folders.extend(["T", "C", "X"].map(|folder| own.join(folder)));
    }

    folders
}

struct Visit {
    path: PathBuf,
    folders: Vec<PathBuf>,
    bytes: u64,
    incomplete: bool,
    rebuildable: bool,
    holds_something_counted: bool,
    large: Vec<LargeItem>,
}

impl Visit {
    fn leave_out_listed_items(&mut self) {
        let listed: u64 = self
            .large
            .iter()
            .filter(|item| item.kind == LargeItemKind::Temporary)
            .filter(|item| Path::new(&item.path).parent() == Some(&self.path))
            .map(|item| item.bytes)
            .sum();

        self.bytes = self.bytes.saturating_sub(listed);
    }

    fn item(&self, kind: LargeItemKind) -> Option<LargeItem> {
        large_item(&self.path, self.bytes, self.incomplete, kind)
    }
}

fn large_item(path: &Path, bytes: u64, incomplete: bool, kind: LargeItemKind) -> Option<LargeItem> {
    let path = path
        .to_str()
        .filter(|path| !path.chars().any(char::is_control))?;

    Some(LargeItem {
        path: path.into(),
        kind,
        bytes,
        incomplete,
    })
}

fn may_be_named(kind: LargeItemKind, owner: u32) -> bool {
    let user = unsafe { libc::geteuid() };

    kind != LargeItemKind::Temporary || user == 0 || owner == user
}

impl Walk {
    fn visit(
        &mut self,
        folder: &Folder,
        path: PathBuf,
        places: &Places,
        kind: LargeItemKind,
    ) -> Visit {
        let counted = self.counted_by_device.entry(folder.device).or_default();
        let mut visit = Visit {
            folders: Vec::new(),
            bytes: folder.own_bytes,
            incomplete: false,
            rebuildable: path.file_name().is_some_and(|name| name == "node_modules"),
            holds_something_counted: false,
            large: Vec::new(),
            path,
        };
        let listed = folder.list(|entry| {
            match entry {
                Entry::Folder(name) => visit.folders.push(visit.path.join(name)),
                Entry::Unreadable => visit.incomplete = true,
                Entry::File { name, size } => {
                    visit.rebuildable |= name == "CACHEDIR.TAG" || name == ".rustc_info.json";

                    let large = (size.bytes >= places.minimum_bytes).then(|| visit.path.join(name));
                    let is_left_out = large.as_ref().is_some_and(|path| {
                        places.skips(path)
                            || !path
                                .symlink_metadata()
                                .is_ok_and(|file| may_be_named(kind, file.uid()))
                    });

                    if !is_left_out && size.shared_id.is_none_or(|id| counted.insert(id)) {
                        visit.bytes += size.bytes;

                        if let Some(path) = large {
                            visit
                                .large
                                .extend(large_item(&path, size.bytes, false, kind));
                        }
                    }
                }
            }

            if self.stop.is_cancelled() {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        });

        visit.incomplete |= listed.is_err();
        visit
    }

    pub fn find_large_items(
        &mut self,
        places: &Places,
        until: Instant,
    ) -> Result<LargeItems, Stopped> {
        let mut items = Vec::new();
        let mut finished = true;

        for (start, kind) in &places.starts {
            let Ok(folder) = Folder::open(start) else {
                continue;
            };
            let device = folder.device;
            let mut open = vec![self.visit(&folder, start.clone(), places, *kind)];

            while let Some(mut current) = open.pop() {
                if self.stop.is_cancelled() {
                    return Err(Stopped);
                }

                if !current.folders.is_empty() && Instant::now() >= until {
                    current.folders.clear();
                    current.incomplete = true;
                    finished = false;
                }

                if let Some(path) = current.folders.pop() {
                    if self.claimed.contains(&path) || places.starts_at(&path) {
                        current.holds_something_counted = true;
                        open.push(current);
                        continue;
                    }

                    let folder = (!places.skips(&path)).then(|| Folder::open(&path));
                    let inside = match folder {
                        Some(Ok(folder))
                            if folder.device == device && may_be_named(*kind, folder.owner) =>
                        {
                            Some(self.visit(&folder, path, places, *kind))
                        }
                        Some(Err(error)) if error.kind() != ErrorKind::NotFound => {
                            current.incomplete = true;
                            None
                        }
                        _ => None,
                    };

                    open.push(current);
                    open.extend(inside);
                    continue;
                }

                let inside_rebuildable = open.iter().any(|outer| outer.rebuildable);
                let Some(outer) = open.last_mut() else {
                    if *kind == LargeItemKind::Temporary {
                        current.leave_out_listed_items();
                        items.extend(
                            current
                                .item(*kind)
                                .filter(|item| item.bytes >= places.minimum_bytes),
                        );
                    }
                    items.append(&mut current.large);
                    break;
                };
                let is_large = current.bytes >= places.minimum_bytes;
                let holds_apps = places.folders_of_apps.contains(&current.path);

                if current.rebuildable
                    && is_large
                    && !inside_rebuildable
                    && !holds_apps
                    && !current.holds_something_counted
                {
                    outer.holds_something_counted = true;
                    outer.large.extend(current.item(LargeItemKind::Rebuildable));
                } else if holds_apps || current.holds_something_counted {
                    outer.holds_something_counted = true;
                    outer.large.append(&mut current.large);
                } else {
                    outer.bytes += current.bytes;
                    outer.incomplete |= current.incomplete;

                    if is_large {
                        outer.large.extend(current.item(*kind));
                    }
                }
            }
        }

        items.sort_by_key(|item| Reverse(item.bytes));

        let largest_left_out = items.get(MAXIMUM_ITEMS).map(|item| item.bytes);

        items.truncate(MAXIMUM_ITEMS);

        Ok(LargeItems {
            items,
            complete_above_bytes: finished
                .then_some(largest_left_out.unwrap_or(places.minimum_bytes)),
        })
    }
}
