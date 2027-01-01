use std::collections::HashSet;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader, Read};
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

fn go_log(file: &Path) -> std::io::Result<bool> {
    let mut first = String::new();
    BufReader::new(fs::File::open(file)?.take(256)).read_line(&mut first)?;
    let mut words = first.split_whitespace();
    Ok(first.is_empty()
        || words
            .next()
            .is_some_and(|time| time.bytes().all(|byte| byte.is_ascii_digit()))
            && matches!(words.next(), Some("get" | "put" | "miss"))
            && words.next().is_some_and(|id| {
                id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
            }))
}

fn private_marker(tmp: &Path, folder: &Path, name: &std::ffi::OsStr) -> bool {
    name == "in-use"
        && folder
            .parent()
            .is_some_and(|parent| parent == tmp.join("private"))
        && folder
            .join(name)
            .symlink_metadata()
            .is_ok_and(|info| info.is_file() && info.len() == 0)
}

fn package_file(name: &std::ffi::OsStr) -> bool {
    let name = name.as_encoded_bytes();
    let digest = name.strip_suffix(b"-exec").unwrap_or(name);
    digest.len() == 126
        && digest
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, PartialEq)]
struct Directory {
    device: u64,
    inode: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

fn directory(path: &Path) -> Option<Directory> {
    let info = path.symlink_metadata().ok()?;
    info.is_dir().then(|| Directory {
        device: info.dev(),
        inode: info.ino(),
        modified: (info.mtime(), info.mtime_nsec()),
        changed: (info.ctime(), info.ctime_nsec()),
    })
}

#[derive(Debug, Default, PartialEq)]
pub(super) struct Checked(Vec<(PathBuf, Directory)>);

impl Checked {
    pub(super) fn unchanged(&self, stop: &Cancel) -> bool {
        self.0
            .iter()
            .rev()
            .all(|(path, before)| !stop.is_cancelled() && directory(path).as_ref() == Some(before))
    }
}

fn walk(
    root: &Path,
    program: &Program,
    stop: &Cancel,
    blocked: &mut Option<String>,
    mut checked: Option<&mut Checked>,
    mut count: impl FnMut(u64, Option<u64>),
) -> Option<()> {
    let tool = program.tool;
    let info = root.symlink_metadata().ok()?;
    let store = match tool {
        Tool::Pnpm if root == program.root => Some(root.to_owned()),
        Tool::Pnpm if root == program.others[1] => Some(root.join("v11")),
        _ => None,
    };
    let files = store.as_ref().map(|path| path.join("files"));
    let tmp = store.as_ref().map(|path| path.join("tmp"));
    let mut pending = vec![root.to_owned()];
    while let Some(current) = pending.pop() {
        if tool == Tool::Pnpm
            && let Some(checked) = &mut checked
        {
            checked.0.push((current.clone(), directory(&current)?));
        }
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
        let in_files = files
            .as_deref()
            .is_some_and(|path| current.parent() == Some(path));
        let valid_bucket = in_files
            && current
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(bucket);
        let in_tmp = tmp.as_deref().filter(|path| current.starts_with(path));
        let mut valid = true;
        folder
            .list(|entry| {
                if let Entry::File { name, .. } = &entry
                    && (in_tmp.is_some_and(|tmp| !private_marker(tmp, &current, name))
                        || (in_files && !(valid_bucket && package_file(name))))
                {
                    blocked.get_or_insert_with(|| metadata::move_files(&current));
                }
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
                    && (name == ".git" || (tool == Tool::Pnpm && name == "HEAD"))
                {
                    if tool == Tool::Go {
                        valid = false;
                        return ControlFlow::Break(());
                    }
                    let repo = if name == "HEAD" {
                        bare_repo(&current)
                    } else {
                        has_git_marker(&current)
                    };
                    match repo {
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
                        } else if tool == Tool::Go && top && name == "log.txt" {
                            match go_log(&current.join(&name)) {
                                Ok(true) => {}
                                Ok(false) => {
                                    blocked.get_or_insert_with(|| move_log(&current));
                                }
                                Err(_) => valid = false,
                            }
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
            let managers = program.others[1].join("v11");
            std::iter::once(&program.root)
                .chain(&program.others)
                .chain([&managers])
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

fn move_log(folder: &Path) -> String {
    format!(
        "Cleaning the Go cache would delete {}, which Go didn't write. Move it, then scan again.",
        folder.join("log.txt").display()
    )
}

fn move_checkout(path: &Path) -> String {
    format!(
        "Move the repo at {} out of the pnpm cache, then scan again.",
        path.display()
    )
}

fn bare_repo(folder: &Path) -> std::io::Result<bool> {
    Ok(folder.join("objects").try_exists()? && folder.join("refs").try_exists()?)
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

pub(super) fn check_contents(program: &Program, stop: &Cancel) -> Result<Checked, String> {
    let mut checked = Checked::default();
    for root in std::iter::once(&program.root).chain(&program.others) {
        if root != &program.root && !root.try_exists().map_err(|_| super::CHANGED)? {
            continue;
        }
        let mut blocked = None;
        walk(
            root,
            program,
            stop,
            &mut blocked,
            Some(&mut checked),
            |_, _| {},
        )
        .ok_or(super::CHANGED)?;
        if let Some(reason) = blocked {
            return Err(reason);
        }
    }
    Ok(checked)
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
        None,
        |size, shared| {
            if shared.is_none_or(|id| seen.insert(id)) {
                bytes += size;
            }
        },
    )?;
    for path in &program.others {
        if path.try_exists().ok()? {
            walk(path, program, stop, &mut blocked, None, |_, _| {})?;
        }
    }
    if before != stamp(program)? {
        return None;
    }
    Some(Cache {
        blocked,
        tool: program.tool,
        version: program.version.clone(),
        path: program.root.clone(),
        other_paths: program.others.clone(),
        bytes,
        stamp: before,
    })
}
