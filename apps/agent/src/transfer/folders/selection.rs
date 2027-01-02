use super::{CHANGED, Folder, LIMIT, Stamp, git_metadata, open, protected, snapshot};
use rustix::fs::{AtFlags, Dir, FileType, statat};
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, Metadata},
    io,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Omission {
    path: String,
    reason: String,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct Omissions {
    count: usize,
    items: Vec<Omission>,
}

impl Omissions {
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub(super) fn record(&mut self, path: &str, reason: &str, direct: bool) -> Result<(), String> {
        let path = display(path);
        if direct {
            return Err(format!("Can't send {path} ({reason})."));
        }
        self.count += 1;
        if self.items.len() < 100 {
            self.items.push(Omission {
                path,
                reason: reason.into(),
            });
        }
        Ok(())
    }

    pub(super) fn nothing(&self, selected: &str) -> String {
        if let Some(item) = self.items.first() {
            format!("Nothing to send. Left out {} ({}).", item.path, item.reason)
        } else {
            format!("Nothing to send. {} contains no files.", display(selected))
        }
    }
}

fn display(path: &str) -> String {
    path.replace(super::invisible, "�")
}

pub(super) fn unreadable(path: &str) -> String {
    format!(
        "Couldn't read {}. Check its permissions and try again.",
        display(path)
    )
}

pub(super) enum Selection {
    Excluded(&'static str),
    Included(File, Metadata),
}

pub(crate) fn settings(dir: &File) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let config = match std::fs::metadata(crate::config::config_directory()) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let m = dir.metadata()?;
    Ok((m.dev(), m.ino()) == (config.dev(), config.ino()))
}

fn regular(dir: &File, name: &str) -> bool {
    statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)
        .is_ok_and(|m| FileType::from_raw_mode(m.st_mode) == FileType::RegularFile)
}

pub(crate) fn build_folder(parent: &File, name: &str) -> bool {
    crate::inspect::rebuildable_folder(
        name,
        |marker| open(parent, name).is_ok_and(|dir| regular(&dir, marker)),
        |marker| regular(parent, marker),
    )
}

pub(super) fn inspect(folder: &Folder, path: &str) -> io::Result<Selection> {
    if protected(path) {
        return Ok(Selection::Excluded("unsupported name"));
    }
    let (parent, name) = match folder.parent(path, false) {
        Err(error) if error.kind() == io::ErrorKind::InvalidInput => {
            return Ok(Selection::Excluded("build folder"));
        }
        result => result?,
    };
    let info = statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    match FileType::from_raw_mode(info.st_mode) {
        FileType::Symlink => return Ok(Selection::Excluded("symbolic link")),
        FileType::RegularFile if info.st_nlink > 1 => return Ok(Selection::Excluded("hard link")),
        FileType::Directory | FileType::RegularFile => {}
        _ => return Ok(Selection::Excluded("not a regular file")),
    }
    let file = open(&parent, name)?;
    let m = file.metadata()?;
    if m.is_dir() {
        if settings(&file)? {
            return Ok(Selection::Excluded("FleetFrog settings"));
        }
        if folder.sending && build_folder(&parent, name) {
            return Ok(Selection::Excluded("build folder"));
        }
    }
    Ok(Selection::Included(file, m))
}

pub(super) fn children(
    dir: &File,
    path: &str,
    omitted: &mut Omissions,
    bytes: &mut usize,
    remaining: usize,
) -> Result<Vec<String>, String> {
    let mut children = Vec::new();
    for entry in Dir::read_from(dir).map_err(|_| unreadable(path))? {
        let entry = entry.map_err(|_| unreadable(path))?;
        let name = entry.file_name().to_str().map_err(|_| {
            format!(
                "A file in {} has a name FleetFrog can't read.",
                display(path)
            )
        })?;
        if name == "." || name == ".." {
            continue;
        }
        let reason = if git_metadata(name) {
            "Git metadata"
        } else if build_folder(dir, name)
            && statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)
                .is_ok_and(|m| FileType::from_raw_mode(m.st_mode) == FileType::Directory)
        {
            "build folder"
        } else {
            ""
        };
        if !reason.is_empty() {
            omitted.record(&format!("{path}/{name}"), reason, false)?;
            continue;
        }
        *bytes += path.len() + 1 + name.len();
        if children.len() >= remaining
            || *bytes > 2 * 1024 * 1024
            || path.len() + 1 + name.len() > 4096
        {
            return Err(LIMIT.into());
        }
        children.push(format!("{path}/{name}"));
    }
    children.sort_unstable();
    Ok(children)
}

pub(super) fn check_directories(
    folder: &Folder,
    directories: &[(String, Stamp)],
) -> Result<(), String> {
    for (path, expected) in directories {
        let current = folder
            .file(path)
            .and_then(|file| file.metadata())
            .and_then(|m| snapshot(&m))
            .map_err(|_| CHANGED)?;
        if current != *expected {
            return Err(format!(
                "{} changed. Review the files again.",
                display(path)
            ));
        }
    }
    Ok(())
}
