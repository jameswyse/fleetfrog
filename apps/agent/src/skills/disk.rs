use std::io::{self, ErrorKind, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest;

use super::SkillFile;

pub enum Folder {
    Missing,
    Real,
    Blocked(PathBuf),
}

pub enum Found {
    Missing,
    File {
        checksum: String,
        size: u64,
        executable: bool,
    },
    Other,
}

impl Found {
    pub fn is(&self, expected: Option<&SkillFile>) -> bool {
        match (self, expected) {
            (Found::Missing, None) => true,
            (
                Found::File {
                    checksum,
                    size,
                    executable,
                },
                Some(file),
            ) => *checksum == file.checksum && *size == file.size && *executable == file.executable,
            _ => false,
        }
    }
}

fn metadata(path: &Path) -> io::Result<Option<std::fs::Metadata>> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

pub fn folder(base: &Path, relative: &Path) -> io::Result<Folder> {
    let mut path = base.to_path_buf();

    for part in relative {
        path.push(part);

        match metadata(&path)? {
            None => return Ok(Folder::Missing),
            Some(found) if !found.is_dir() => return Ok(Folder::Blocked(path)),
            Some(_) => {}
        }
    }

    Ok(Folder::Real)
}

pub fn hash(path: &Path) -> io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut context = digest::Context::new(&digest::SHA256);
    let mut buffer = vec![0; 64 * 1024];

    loop {
        match file.read(&mut buffer)? {
            0 => {
                return Ok(context
                    .finish()
                    .as_ref()
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect());
            }
            read => context.update(&buffer[..read]),
        }
    }
}

pub fn find(base: &Path, relative: &Path, sizes: &[u64]) -> io::Result<Found> {
    match folder(base, relative.parent().unwrap_or(Path::new("")))? {
        Folder::Missing => return Ok(Found::Missing),
        Folder::Blocked(_) => return Ok(Found::Other),
        Folder::Real => {}
    }

    let full = base.join(relative);

    Ok(match metadata(&full)? {
        None => Found::Missing,
        Some(found) if !found.is_file() => Found::Other,
        Some(found) => Found::File {
            checksum: if sizes.contains(&found.len()) {
                hash(&full)?
            } else {
                String::new()
            },
            size: found.len(),
            executable: found.permissions().mode() & 0o100 != 0,
        },
    })
}

const LEFT_BY_TOOLS: [&str; 8] = [
    ".DS_Store",
    ".cache",
    ".git",
    ".venv",
    "__pycache__",
    "node_modules",
    "venv",
    ".pytest_cache",
];
const MOST_EXTRAS: usize = 50;
const MOST_LOOKED_AT: usize = 5000;

pub fn extras(base: &Path, expected: impl Fn(&str) -> bool) -> Vec<String> {
    let mut extras = Vec::new();
    let mut folders = vec![PathBuf::new()];
    let mut looked_at = 0;

    while let Some(relative) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(base.join(&relative)) else {
            continue;
        };

        for entry in entries.flatten() {
            looked_at += 1;

            if looked_at > MOST_LOOKED_AT || extras.len() == MOST_EXTRAS {
                extras.sort();
                return extras;
            }

            let name = entry.file_name();

            if LEFT_BY_TOOLS.iter().any(|ignored| name == *ignored) {
                continue;
            }

            let path = relative.join(&name);

            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                folders.push(path);
            } else if let Some(path) = path.to_str().filter(|path| !expected(path)) {
                extras.push(path.to_string());
            }
        }
    }

    extras.sort();
    extras
}

pub fn prune(mut folder: PathBuf, top: &Path) {
    while folder.starts_with(top) {
        if !std::fs::symlink_metadata(&folder).is_ok_and(|found| found.is_dir()) {
            return;
        }

        let Ok(entries) = std::fs::read_dir(&folder) else {
            return;
        };
        let entries: Vec<_> = entries.flatten().collect();
        let only_caches = entries.iter().all(|entry| {
            entry.file_name() == "__pycache__" && entry.file_type().is_ok_and(|kind| kind.is_dir())
        });

        if !only_caches
            || entries
                .iter()
                .any(|entry| std::fs::remove_dir_all(entry.path()).is_err())
            || std::fs::remove_dir(&folder).is_err()
            || !folder.pop()
        {
            return;
        }
    }
}
