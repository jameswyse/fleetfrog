use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::audit::{self, AuditEntry};
use crate::config::{ConfigUnavailable, config_directory, describe_io, read_optional};
use crate::files::replace_private;
use crate::paths;
use crate::policy::lock_policy;
use crate::silent_drives::ask;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct PrivateFolder {
    path: String,
    resolved: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct PrivateFolders {
    folders: Vec<PrivateFolder>,
}

pub struct Boundaries(Vec<String>);

impl Boundaries {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn hold<'a>(&self, places: impl IntoIterator<Item = &'a String>) -> bool {
        places
            .into_iter()
            .any(|place| self.0.iter().any(|folder| paths::is_within(place, folder)))
    }

    pub fn paths(&self) -> Vec<PathBuf> {
        self.0.iter().map(PathBuf::from).collect()
    }
}

pub enum NotShared {
    NotListed,
    Inside(String),
}

impl PrivateFolders {
    #[cfg(test)]
    pub fn of(paths: &[&str]) -> PrivateFolders {
        PrivateFolders {
            folders: paths.iter().map(|path| named(path)).collect(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.folders.is_empty()
    }

    pub fn paths(&self) -> Vec<String> {
        self.folders
            .iter()
            .map(|folder| folder.path.clone())
            .collect()
    }

    pub async fn boundaries(&self) -> Boundaries {
        let mut boundaries = Vec::new();

        for PrivateFolder { path, resolved } in &self.folders {
            let linked = path.clone();
            let now = ask(path, move || paths::resolve_existing(&linked)).await;

            boundaries.extend([path.clone(), resolved.clone()]);
            boundaries.extend(now.into_iter().flatten());
        }

        boundaries.sort_unstable();
        boundaries.dedup();
        Boundaries(boundaries)
    }

    fn keep(&mut self, folder: PrivateFolder) -> Result<bool, ConfigUnavailable> {
        let is_new = !self.folders.iter().any(|listed| listed.path == folder.path);

        if is_new {
            self.folders.push(folder);
            self.folders
                .sort_by(|left, right| left.path.cmp(&right.path));
            save(self)?;
        }

        Ok(is_new)
    }

    fn remove(&mut self, folder: &PrivateFolder) -> Result<(), NotShared> {
        let listed = self.folders.len();

        self.folders
            .retain(|other| other.path != folder.path && other.resolved != folder.resolved);

        if let Some(outer) = self.folders.iter().find(|other| {
            paths::is_within(&folder.path, &other.path)
                || paths::is_within(&folder.resolved, &other.resolved)
        }) {
            return Err(NotShared::Inside(outer.path.clone()));
        }
        if self.folders.len() == listed {
            return Err(NotShared::NotListed);
        }

        Ok(())
    }
}

pub fn list_path() -> String {
    paths::join(&config_directory(), "private-folders.json")
}

pub fn load() -> Result<PrivateFolders, ConfigUnavailable> {
    let path = list_path();

    match read_optional(&path)? {
        None => Ok(PrivateFolders::default()),
        Some(text) => serde_json::from_str(&text).map_err(|_| ConfigUnavailable {
            path,
            message: "It isn't a valid list of folders.".into(),
        }),
    }
}

fn save(folders: &PrivateFolders) -> Result<(), ConfigUnavailable> {
    let path = list_path();
    let json = serde_json::to_string(folders).expect("the folders encode as JSON");

    replace_private(&path, format!("{json}\n").as_bytes()).map_err(|error| ConfigUnavailable {
        path,
        message: describe_io(&error),
    })?;
    audit::write(AuditEntry::PrivateFoldersChanged {
        folders: folders.paths(),
    });
    Ok(())
}

pub(crate) fn named(path: &str) -> PrivateFolder {
    PrivateFolder {
        path: path.to_string(),
        resolved: paths::resolve_existing(path).unwrap_or_else(|_| path.to_string()),
    }
}

pub fn is_folder_or_missing(path: &str) -> bool {
    std::fs::metadata(path).map_or(true, |found| found.is_dir())
}

pub fn is_missing(path: &str) -> std::io::Result<bool> {
    Path::new(path).try_exists().map(|exists| !exists)
}

pub fn keep(path: &str) -> Result<bool, ConfigUnavailable> {
    let mut folder = named(path);
    let _lock = lock_policy()?;
    let mut folders = load()?;
    if folders
        .folders
        .iter()
        .any(|saved| saved.path == folder.path && saved.resolved != folder.resolved)
    {
        folder.path.clone_from(&folder.resolved);
    }
    folders.keep(folder)
}

pub(crate) fn keep_locked(folder: PrivateFolder) -> Result<bool, ConfigUnavailable> {
    load()?.keep(folder)
}

pub fn remove_exclusion_locked(path: &str) -> Result<(), String> {
    let mut folders = load().map_err(|e| e.message)?;
    let index = folders
        .folders
        .iter()
        .position(|f| f.path == path)
        .ok_or("This folder isn't excluded anymore.")?;
    let removed = folders.folders.remove(index);
    if folders.folders.iter().any(|other| {
        paths::is_below(path, &other.path) || paths::is_below(&removed.resolved, &other.resolved)
    }) {
        return Err("Another exclusion still covers this folder.".into());
    }
    save(&folders).map_err(|e| e.message)
}

pub fn share(path: &str) -> Result<Result<(), NotShared>, ConfigUnavailable> {
    let folder = named(path);
    let _lock = lock_policy()?;
    let mut folders = load()?;
    let before = folders.clone();
    let shared = folders.remove(&folder);

    if folders != before {
        save(&folders)?;
    }

    drop(_lock);
    if shared.is_ok()
        && let Some(outer) = folders.folders.iter().find(|other| {
            paths::resolve_existing(&other.path)
                .is_ok_and(|now| paths::is_within(&folder.resolved, &now))
        })
    {
        return Ok(Err(NotShared::Inside(outer.path.clone())));
    }

    Ok(shared)
}
