use std::collections::HashSet;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::ControlFlow;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use super::{Cache, Tool, metadata, programs::Program};
use crate::cancel::Cancel;
use crate::disk_use::listing::{Entry, Folder};

fn dedicated(home: &Path, root: &Path) -> bool {
    home.parent().is_some()
        && !root
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
        && root != home
        && root.starts_with(home)
        && root
            .to_str()
            .is_some_and(|path| !path.chars().any(char::is_control))
        && root.ancestors().take_while(|p| *p != home).all(|p| {
            matches!(has_git_marker(p), Ok(false))
                && match p.symlink_metadata() {
                    Ok(info) => {
                        info.is_dir()
                            && info.uid() == unsafe { libc::geteuid() }
                            && info.mode() & 0o002 == 0
                    }
                    Err(e) => e.kind() == std::io::ErrorKind::NotFound,
                }
        })
}

fn bucket(name: &str) -> bool {
    name.len() == 2
        && name
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9'| b'a'..=b'f'))
}

fn artifact(bucket: &str, name: &str) -> bool {
    name.starts_with(bucket)
        && name.len() == 66
        && name.as_bytes()[..64].iter().all(u8::is_ascii_hexdigit)
        && (name.ends_with("-a") || name.ends_with("-d"))
}

fn walk(
    root: &Path,
    program: &Program,
    stop: &Cancel,
    blocked: &mut Option<String>,
    mut count: impl FnMut(u64, Option<u64>),
) -> Option<()> {
    let tool = program.tool;
    let info = root.symlink_metadata().ok()?;
    let mut pending = vec![root.to_owned()];
    while let Some(current) = pending.pop() {
        let folder = Folder::open(&current).ok()?;
        if folder.device != info.dev() || stop.is_cancelled() {
            return None;
        }
        let layout = program
            .others
            .first()
            .and_then(|cache| metadata::layout(cache, &current));
        if matches!(layout, Some(metadata::Layout::Unknown)) {
            blocked.get_or_insert_with(|| metadata::move_files(&current));
            return Some(());
        }
        let top = current == root;
        let executable = tool == Tool::Go && !top && current.parent() != Some(root);
        let in_bucket = |name: &std::ffi::OsStr| {
            current
                .file_name()
                .and_then(|n| n.to_str())
                .zip(name.to_str())
                .is_some_and(|(dir, file)| artifact(dir, file))
        };
        if tool == Tool::Pnpm {
            count(folder.own_bytes, None);
        }
        let mut valid = true;
        folder
            .list(|entry| {
                if let Some(layout) = layout {
                    if let Entry::File { name, .. } = &entry
                        && (!layout.accepts(name)
                            || !current
                                .join(name)
                                .symlink_metadata()
                                .is_ok_and(|info| info.is_file()))
                    {
                        blocked.get_or_insert_with(|| metadata::move_files(&current));
                        return ControlFlow::Break(());
                    }
                } else if let Entry::Folder(name) | Entry::File { name, .. } = &entry
                    && name == ".git"
                {
                    if tool == Tool::Go {
                        valid = false;
                        return ControlFlow::Break(());
                    }
                    match has_git_marker(&current) {
                        Ok(true) => {
                            blocked.get_or_insert_with(|| move_checkout(&current));
                        }
                        Ok(false) => {}
                        Err(_) => {
                            valid = false;
                            return ControlFlow::Break(());
                        }
                    }
                }
                match entry {
                    Entry::Unreadable => valid = false,
                    Entry::Folder(name) => {
                        if tool == Tool::Pnpm
                            || (top && name.to_str().is_some_and(bucket))
                            || (!top
                                && !executable
                                && in_bucket(&name)
                                && name.as_encoded_bytes().ends_with(b"-d"))
                        {
                            pending.push(current.join(name));
                        } else if !top || name == "log.txt" {
                            valid = false;
                        }
                    }
                    Entry::File { name, size } => {
                        if top
                            && (current.join(&name).is_symlink()
                                || (tool == Tool::Go && name.to_str().is_some_and(bucket)))
                        {
                            valid = false;
                        }
                        if tool == Tool::Go && !top {
                            if executable {
                                valid &= current
                                    .join(&name)
                                    .symlink_metadata()
                                    .is_ok_and(|info| info.is_file() && info.mode() & 0o111 != 0);
                            } else {
                                valid &= in_bucket(&name);
                            }
                        }
                        if tool == Tool::Pnpm || !top || name == "log.txt" {
                            count(size.bytes, size.shared_id);
                        }
                    }
                }
                if !valid || stop.is_cancelled() {
                    ControlFlow::Break(())
                } else {
                    ControlFlow::Continue(())
                }
            })
            .ok()?;
        if !valid || stop.is_cancelled() {
            return None;
        }
    }
    Some(())
}

pub(super) fn stamp(program: &Program) -> Option<String> {
    let mut hash = DefaultHasher::new();
    program.hash(&mut hash);
    let mut checked: Vec<&Path> = vec![];
    for path in std::iter::once(&program.root).chain(&program.others) {
        if !dedicated(&program.home, path)
            || checked
                .iter()
                .any(|other| other.starts_with(path) || path.starts_with(other))
        {
            return None;
        }
        checked.push(path);
        let identity = match path.symlink_metadata() {
            Ok(info) if info.is_dir() => Some((info.dev(), info.ino())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && path != &program.root => None,
            _ => return None,
        };
        identity.hash(&mut hash);
    }
    Some(crate::sha256_hex(&hash.finish().to_le_bytes()))
}

pub(super) fn safe(program: &Program) -> bool {
    match program.tool {
        Tool::Pnpm => {
            std::iter::once(&program.root)
                .chain(&program.others)
                .all(|root| match fs::read_dir(root) {
                    Ok(mut entries) => entries.all(|item| {
                        item.and_then(|entry| entry.file_type())
                            .is_ok_and(|kind| !kind.is_symlink())
                    }),
                    Err(error) => {
                        error.kind() == std::io::ErrorKind::NotFound && root != &program.root
                    }
                })
                && program
                    .root
                    .join("index.db")
                    .symlink_metadata()
                    .is_ok_and(|file| file.is_file())
                && program
                    .root
                    .join("files")
                    .symlink_metadata()
                    .is_ok_and(|dir| dir.is_dir())
        }
        Tool::Go => {
            if program
                .root
                .to_str()
                .is_none_or(|path| path.contains(['*', '?', '[', '\\']))
            {
                return false;
            }
            let readme = program.root.join("README");
            readme
                .symlink_metadata()
                .is_ok_and(|info| info.is_file() && info.len() < 4096)
                && fs::read_to_string(readme).is_ok_and(|text| {
                    text.starts_with(
                        "This directory holds cached build artifacts from the Go build system.",
                    )
                })
        }
    }
}

fn move_checkout(path: &Path) -> String {
    format!(
        "Move the repo at {} out of the pnpm cache, then scan again.",
        path.display()
    )
}

fn has_git_marker(folder: &Path) -> std::io::Result<bool> {
    let marker = folder.join(".git");
    match marker.symlink_metadata() {
        Ok(info) if info.is_dir() => match marker.join("HEAD").symlink_metadata() {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        },
        Ok(info) => Ok(info.is_file() || info.is_symlink()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn store_checkout(
    store: &Path,
    managers: &Path,
    stop: &Cancel,
) -> std::io::Result<Option<PathBuf>> {
    let files = [store.join("files"), managers.join("v11/files")];
    let mut pending = vec![store.to_owned()];
    if managers.try_exists()? {
        pending.push(managers.to_owned());
    }
    while let Some(folder) = pending.pop() {
        let buckets = files.contains(&folder);
        for entry in fs::read_dir(&folder)? {
            if stop.is_cancelled() {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            let entry = entry?;
            if entry.file_name() == ".git" && has_git_marker(&folder)? {
                return Ok(Some(folder));
            }
            if entry.file_type()?.is_dir() {
                let path = entry.path();
                if !buckets {
                    pending.push(path);
                } else if has_git_marker(&path)? {
                    return Ok(Some(path));
                }
            }
        }
    }
    Ok(None)
}

pub(super) fn check_contents(program: &Program, stop: &Cancel) -> Result<(), String> {
    match program.tool {
        Tool::Go => walk(&program.root, program, stop, &mut None, |_, _| {})
            .ok_or_else(|| super::CHANGED.into()),
        Tool::Pnpm => {
            let cache = &program.others[0];
            if cache.try_exists().map_err(|_| super::CHANGED)? {
                let mut blocked = None;
                walk(cache, program, stop, &mut blocked, |_, _| {}).ok_or(super::CHANGED)?;
                if let Some(reason) = blocked {
                    return Err(reason);
                }
            }
            match store_checkout(&program.root, &program.others[1], stop) {
                Ok(None) => Ok(()),
                Ok(Some(repo)) => Err(move_checkout(&repo)),
                Err(_) => Err(super::CHANGED.into()),
            }
        }
    }
}

pub(super) fn ready(program: &Program, reviewed: &str, stop: &Cancel) -> bool {
    !stop.is_cancelled()
        && program.blocked().is_none()
        && stamp(program).as_deref() == Some(reviewed)
        && safe(program)
}

pub(super) fn measure(program: &Program, stop: &Cancel) -> Option<Cache> {
    let before = stamp(program)?;
    let mut blocked = program.blocked();
    if blocked.is_none() && !safe(program) {
        return None;
    }
    let mut bytes = 0;
    let mut seen = HashSet::new();
    walk(
        &program.root,
        program,
        stop,
        &mut blocked,
        |size, shared| {
            if shared.is_none_or(|id| seen.insert(id)) {
                bytes += size;
            }
        },
    )?;
    for path in &program.others {
        if path.try_exists().ok()? {
            walk(path, program, stop, &mut blocked, |_, _| {})?;
        }
    }
    if before != stamp(program)? {
        return None;
    }
    (bytes > 0).then(|| Cache {
        blocked,
        tool: program.tool,
        version: program.version.clone(),
        path: program.root.clone(),
        other_paths: program.others.clone(),
        bytes,
        stamp: before,
    })
}
