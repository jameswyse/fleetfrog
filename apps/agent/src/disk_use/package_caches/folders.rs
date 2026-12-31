use std::collections::HashSet;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::ControlFlow;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use super::{Cache, Tool, programs::Program};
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
            matches!(p.join(".git").try_exists(), Ok(false))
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

fn snapshot(root: &Path, tool: Tool, stop: &Cancel, stamp: &mut DefaultHasher) -> Option<u64> {
    let info = root.symlink_metadata().ok()?;
    (info.dev(), info.ino(), info.ctime(), info.ctime_nsec()).hash(stamp);
    let mut pending = vec![root.to_owned()];
    let mut seen = HashSet::new();
    let mut bytes = 0;
    while let Some(current) = pending.pop() {
        let folder = Folder::open(&current).ok()?;
        if folder.device != info.dev() || stop.is_cancelled() {
            return None;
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
        (current.as_os_str(), folder.modified_seconds).hash(stamp);
        if tool == Tool::Pnpm {
            bytes += folder.own_bytes;
        }
        let mut valid = true;
        folder
            .list(|entry| {
                match entry {
                    Entry::Unreadable => valid = false,
                    Entry::Folder(name) => {
                        if name == ".git" {
                            valid = false;
                        } else if tool == Tool::Pnpm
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
                        if name == ".git"
                            || (top
                                && (current.join(&name).is_symlink()
                                    || (tool == Tool::Go && name.to_str().is_some_and(bucket))))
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
                        if (tool == Tool::Pnpm || !top || name == "log.txt")
                            && size.shared_id.is_none_or(|id| seen.insert(id))
                        {
                            bytes += size.bytes;
                        }
                        (
                            name,
                            size.inode,
                            size.logical_bytes,
                            size.modified_seconds,
                            size.modified_nanos,
                            size.changed,
                        )
                            .hash(stamp);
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
    Some(bytes)
}

pub(super) fn identities(program: &Program) -> Option<super::RootIdentities> {
    std::iter::once(&program.root)
        .chain(&program.others)
        .map(|path| match path.symlink_metadata() {
            Ok(info) if info.is_dir() => Some(Some((
                info.dev(),
                info.ino(),
                info.ctime(),
                info.ctime_nsec(),
            ))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(None),
            _ => None,
        })
        .collect()
}

pub(super) fn safe(program: &Program) -> bool {
    let mut checked: Vec<&Path> = vec![];
    for path in std::iter::once(&program.root).chain(&program.others) {
        if !dedicated(&program.home, path)
            || checked
                .iter()
                .any(|other| other.starts_with(path) || path.starts_with(other))
        {
            return false;
        }
        checked.push(path);
    }
    match program.tool {
        Tool::Pnpm => {
            ["projects", "links"]
                .iter()
                .all(|name| !program.root.join(name).is_symlink())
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

pub(super) fn measure(program: &Program, stop: &Cancel) -> Option<Cache> {
    let mut stamp = DefaultHasher::new();
    program.hash(&mut stamp);
    let root = &program.root;
    if !safe(program) {
        return None;
    }
    let before = identities(program)?;
    let mut bytes = 0;
    for path in std::iter::once(root).chain(&program.others) {
        if path.try_exists().ok()? {
            let size = snapshot(path, program.tool, stop, &mut stamp)?;
            if path == root {
                bytes = size;
            }
        }
    }
    if before != identities(program)? {
        return None;
    }
    (bytes > 0).then(|| Cache {
        roots: before,
        blocked: None,
        tool: program.tool,
        version: program.version.clone(),
        path: root.clone(),
        other_paths: program.others.clone(),
        bytes,
        stamp: crate::sha256_hex(&stamp.finish().to_le_bytes()),
    })
}
