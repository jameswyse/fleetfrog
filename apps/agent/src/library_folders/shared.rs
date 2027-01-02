use serde::{Deserialize, Serialize};

use crate::audit::{self, AuditEntry};
use crate::config::{config_directory, read_optional};
use crate::files::replace_private;
use crate::paths;
use crate::policy;
use crate::protocol::Tier;
use crate::transfer::access::{Refused, Root};

const UNREADABLE: &str = "This machine's list of Library folders can't be read.";
const UNAVAILABLE: &str = "Check that the folder exists and hasn't moved.";
const PRIVATE: &str = "That folder can't be shown. Choose one that isn't your whole home folder, hidden, or used for keys or settings.";
pub const NONE_CHOSEN: &str =
    "Choose a folder to show, such as fleetfrog agent allow library-folders ~/Documents.";
const OUTSIDE_HOME: &str = "Choose a folder inside the home folder. To show another folder, run fleetfrog agent allow library-folders <folder> on the machine.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Chooser {
    Machine,
    Hub,
}

fn hub_may_choose(path: &str) -> bool {
    let home = std::fs::canonicalize(paths::home())
        .ok()
        .and_then(|home| home.into_os_string().into_string().ok())
        .unwrap_or_else(paths::home);
    let app_data = paths::join(&home, "Library");
    home != "/"
        && paths::is_within(path, &home)
        && !(cfg!(target_os = "macos") && paths::is_within(path, &app_data))
}

#[derive(Clone, Serialize, Deserialize)]
struct SharedFolder {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    given: Option<String>,
    #[serde(flatten)]
    root: Root,
}

#[derive(Default, Serialize, Deserialize)]
pub struct SharedFolders {
    folders: Vec<SharedFolder>,
}

pub struct Covered {
    pub root: Root,
    pub inside: String,
}

pub enum Removal {
    Removed,
    Emptied,
    Covered(String),
}

fn below<'a>(folder: &'a str, parent: &str) -> Option<&'a str> {
    paths::is_within(folder, parent).then(|| folder[parent.len()..].trim_start_matches('/'))
}

impl SharedFolders {
    pub fn is_empty(&self) -> bool {
        self.folders.is_empty()
    }

    pub fn paths(&self) -> Vec<String> {
        let mut paths: Vec<String> = self
            .folders
            .iter()
            .flat_map(|folder| [Some(folder.root.path.clone()), folder.given.clone()])
            .flatten()
            .collect();
        paths.sort_unstable();
        paths.dedup();
        paths
    }

    pub fn roots(&self) -> Vec<String> {
        self.folders
            .iter()
            .map(|folder| folder.root.path.clone())
            .collect()
    }

    pub fn covering(&self, folder: &str) -> Option<Covered> {
        self.folders
            .iter()
            .flat_map(|shared| {
                [Some(shared.root.path.as_str()), shared.given.as_deref()]
                    .into_iter()
                    .flatten()
                    .filter_map(|parent| below(folder, parent))
                    .map(move |inside| (shared, inside))
            })
            .min_by_key(|(_, inside)| inside.len())
            .map(|(shared, inside)| Covered {
                root: shared.root.clone(),
                inside: inside.to_owned(),
            })
    }

    pub fn allow(&mut self, folder: &str, chooser: Chooser) -> Result<(), String> {
        let root = Root::new(folder).map_err(|refused| match refused {
            Refused::Unavailable => UNAVAILABLE,
            Refused::Private => PRIVATE,
        })?;
        if chooser == Chooser::Hub && !hub_may_choose(&root.path) {
            return Err(OUTSIDE_HOME.into());
        }
        let shared = SharedFolder {
            given: (folder != root.path).then(|| folder.to_owned()),
            root,
        };
        self.folders
            .retain(|other| other.root.path != shared.root.path);
        self.folders.push(shared);
        self.folders
            .sort_by(|left, right| left.root.path.cmp(&right.root.path));
        Ok(())
    }

    pub fn remove(&mut self, folder: &str) -> Result<Removal, String> {
        let resolved = paths::resolve_existing(folder).ok();
        let saved = self
            .folders
            .iter()
            .position(|shared| {
                shared.root.path == folder || shared.given.as_deref() == Some(folder)
            })
            .or_else(|| {
                self.folders
                    .iter()
                    .position(|shared| Some(&shared.root.path) == resolved.as_ref())
            });
        let Some(saved) = saved else {
            return Err(match self.covering(resolved.as_deref().unwrap_or(folder)) {
                Some(parent) => format!(
                    "This folder is shown through {}. Remove that folder instead.",
                    parent.root.path
                ),
                None => "That folder isn't in the list of Library folders.".into(),
            });
        };
        let removed = self.folders.remove(saved);
        if let Some(parent) = self.covering(&removed.root.path) {
            self.folders.insert(saved, removed);
            return Ok(Removal::Covered(parent.root.path));
        }
        Ok(if self.folders.is_empty() {
            Removal::Emptied
        } else {
            Removal::Removed
        })
    }
}

pub fn file() -> String {
    paths::join(&config_directory(), "library-folders.json")
}

pub fn read() -> Result<SharedFolders, String> {
    match read_optional(&file()).map_err(|_| UNREADABLE)? {
        None => Ok(SharedFolders::default()),
        Some(text) => serde_json::from_str(&text).map_err(|_| UNREADABLE.into()),
    }
}

fn save(folders: &SharedFolders) -> Result<(), String> {
    let json = serde_json::to_string(folders).map_err(|_| UNREADABLE)?;
    replace_private(&file(), format!("{json}\n").as_bytes()).map_err(|error| error.to_string())?;
    audit::write(AuditEntry::LibraryFoldersChanged {
        folders: folders.paths(),
    });
    Ok(())
}

pub fn allowed() -> Option<SharedFolders> {
    policy::load_policy()
        .is_ok_and(|policy| policy.allows(Tier::LibraryFolders))
        .then(read)?
        .ok()
}

pub fn allow_locked(folder: Option<&str>, chooser: Chooser) -> Result<(), String> {
    let mut folders = read()?;
    match folder {
        Some(folder) => {
            folders.allow(folder, chooser)?;
            save(&folders)
        }
        None if folders.is_empty() => Err(NONE_CHOSEN.into()),
        None => Ok(()),
    }
}

pub fn deny_locked(folder: &str) -> Result<Removal, String> {
    let mut folders = read()?;
    let removal = folders.remove(folder)?;
    if !matches!(removal, Removal::Covered(_)) {
        save(&folders)?;
    }
    Ok(removal)
}

pub fn allow(folder: Option<&str>) -> Result<(), String> {
    let _lock = policy::lock_policy().map_err(|error| error.message)?;
    allow_locked(folder, Chooser::Machine)
}

pub fn deny(folder: &str) -> Result<Removal, String> {
    let _lock = policy::lock_policy().map_err(|error| error.message)?;
    deny_locked(folder)
}
