use std::collections::HashSet;
use std::fs::{self, File, Permissions};
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt, symlink};
use std::path::{Component, Path, PathBuf};

use aws_lc_rs::digest::{Context, SHA256};
use tar::{Archive, Builder, Header};

use super::{Review, git};

struct HashWriter<W> {
    output: W,
    digest: Context,
}

impl<W: Write> Write for HashWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = self.output.write(bytes)?;
        self.digest.update(&bytes[..count]);
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

impl<W> HashWriter<W> {
    fn new(output: W) -> Self {
        Self {
            output,
            digest: Context::new(&SHA256),
        }
    }

    fn finish(self) -> String {
        self.digest
            .finish()
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

fn regular(path: &Path) -> io::Result<File> {
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Expected an archive file."));
    }
    Ok(file)
}

fn read_back(path: &Path) -> io::Result<File> {
    let input = regular(path)?;
    #[cfg(target_os = "linux")]
    rustix::fs::fadvise(&input, 0, None, rustix::fs::Advice::DontNeed)?;
    #[cfg(target_os = "macos")]
    rustix::fs::fcntl_nocache(&input, true)?;
    Ok(input)
}

pub fn matches_manifest(path: &Path, expected: &[u8]) -> io::Result<bool> {
    let mut bytes = Vec::new();
    read_back(path)?
        .take(expected.len() as u64 + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes == expected)
}

fn transfer<W: Write>(source: File, output: W) -> io::Result<HashWriter<W>> {
    let mut source = io::BufReader::with_capacity(1024 * 1024, source);
    let mut writer = HashWriter::new(output);
    io::copy(&mut source, &mut writer)?;
    Ok(writer)
}

pub fn copy(source: &Path, destination: &Path) -> io::Result<String> {
    let source = regular(source)?;
    let file = File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(destination)?;
    let target = transfer(source, file)?;
    target.output.sync_all()?;
    Ok(target.finish())
}

pub fn checksum(path: &Path) -> io::Result<String> {
    Ok(transfer(read_back(path)?, io::sink())?.finish())
}

fn personal(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return true;
    };
    let name = name.to_lowercase();
    name.starts_with(".env")
        || name.contains("note")
        || name.contains(".sqlite")
        || name.contains(".db")
        || name.contains(".duckdb")
        || name.ends_with(".mdb")
        || name.ends_with(".realm")
        || name.ends_with(".bak")
        || name.ends_with(".kdb")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.ends_with(".sql")
        || name.ends_with(".kdbx")
}

fn entries(path: &Path) -> io::Result<Vec<PathBuf>> {
    let mut paths = fs::read_dir(path)?
        .map(|entry| entry.map(|e| e.path()))
        .collect::<io::Result<Vec<_>>>()?;
    paths.sort_unstable();
    Ok(paths)
}

fn rebuildable(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    match name {
        ".cache" => path.join("CACHEDIR.TAG").is_file(),
        "venv" | ".venv" => path.join("pyvenv.cfg").is_file(),
        "target" => path.join(".rustc_info.json").is_file() || path.join("CACHEDIR.TAG").is_file(),
        "build" | "dist" => path.parent().is_some_and(|root| {
            [
                "package.json",
                "pyproject.toml",
                "build.gradle",
                "build.gradle.kts",
                "CMakeLists.txt",
            ]
            .iter()
            .any(|name| root.join(name).is_file())
        }),
        _ => crate::inspect::cache_folder_name(name).is_some(),
    }
}

fn managed_tree(root: &Path) -> bool {
    match root.file_name().and_then(|s| s.to_str()) {
        Some("node_modules") => [".modules.yaml", ".package-lock.json", ".yarn-integrity"]
            .iter()
            .any(|marker| root.join(marker).is_file()),
        _ => false,
    }
}

fn generated(root: &Path, child: &Path, managed: bool) -> bool {
    let Some(name) = child.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let extension = child
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let relative = child.strip_prefix(root).unwrap();
    let first = relative
        .iter()
        .next()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    match root.file_name().and_then(|s| s.to_str()) {
        Some(".venv" | "venv") => {
            matches!(
                first,
                "bin"
                    | "lib"
                    | "lib64"
                    | "share"
                    | "include"
                    | "Scripts"
                    | "Lib"
                    | "pyvenv.cfg"
                    | ".gitignore"
            ) || matches!(extension, "pyc" | "pyo")
        }
        Some("target") => matches!(
            first,
            "debug" | "release" | "doc" | "package" | "tmp" | "CACHEDIR.TAG" | ".rustc_info.json"
        ),
        Some("node_modules" | ".pnpm") => {
            let installed = managed
                && (relative.parent() != Some(Path::new(""))
                    || child.is_symlink()
                    || matches!(
                        name,
                        ".modules.yaml"
                            | ".pnpm-workspace-state-v1.json"
                            | ".package-lock.json"
                            | ".yarn-integrity"
                    ));
            installed
                || matches!(
                    name,
                    "package.json"
                        | "README.md"
                        | "readme.md"
                        | "LICENSE"
                        | "LICENSE.md"
                        | "LICENSE.txt"
                        | "CHANGELOG.md"
                        | "lock.yaml"
                )
                || matches!(
                    extension,
                    "js" | "mjs"
                        | "cjs"
                        | "map"
                        | "css"
                        | "ts"
                        | "tsx"
                        | "jsx"
                        | "mts"
                        | "cts"
                        | "node"
                        | "wasm"
                        | "svg"
                        | "woff"
                        | "woff2"
                )
        }
        _ => {
            matches!(name, "CACHEDIR.TAG" | "index.html")
                || matches!(
                    extension,
                    "js" | "css"
                        | "mjs"
                        | "cjs"
                        | "map"
                        | "tsbuildinfo"
                        | "pyc"
                        | "pyo"
                        | "o"
                        | "class"
                        | "rmeta"
                        | "rlib"
                        | "d"
                        | "wasm"
                        | "so"
                        | "dylib"
                        | "a"
                )
        }
    }
}

fn omitted_bytes(
    root: &Path,
    managed: bool,
    path: &Path,
    digest: &mut HashWriter<io::Sink>,
) -> io::Result<Option<u64>> {
    let mut size = 0;
    for child in entries(path)? {
        if personal(&child) || child.file_name().is_some_and(|name| name == ".git") {
            return Ok(None);
        }
        let meta = child.symlink_metadata()?;
        digest.write_all(child.strip_prefix(root).unwrap().as_os_str().as_bytes())?;
        digest.write_all(&[0])?;
        digest.write_all(&meta.mode().to_le_bytes())?;
        if meta.is_dir() {
            let Some(bytes) = omitted_bytes(root, managed, &child, digest)? else {
                return Ok(None);
            };
            size += bytes;
        } else if meta.is_file() && generated(root, &child, managed) {
            digest.write_all(&meta.len().to_le_bytes())?;
            size += io::copy(&mut regular(&child)?, digest)?;
        } else if meta.is_symlink()
            && (generated(root, &child, managed)
                || child.parent().is_some_and(|p| p.ends_with(".bin")))
        {
            let target = fs::read_link(&child)?;
            digest.write_all(target.as_os_str().as_bytes())?;
            digest.write_all(&[0])?;
            size += meta.len();
        } else {
            return Ok(None);
        }
    }
    Ok(Some(size))
}

struct Snapshot<'a, W: Write> {
    root: &'a Path,
    ignored: HashSet<PathBuf>,
    archive: Builder<HashWriter<W>>,
    omitted: HashWriter<io::Sink>,
    review: Review,
}

impl<W: Write> Snapshot<'_, W> {
    fn add(&mut self, path: &Path) -> io::Result<()> {
        let relative = path.strip_prefix(self.root).unwrap();
        if relative != Path::new(".git") && path.file_name().is_some_and(|name| name == ".git") {
            return Err(io::Error::other(
                "Move nested repositories or submodules out before archiving.",
            ));
        }
        let meta = path.symlink_metadata()?;
        if meta.is_dir()
            && self.ignored.contains(relative)
            && rebuildable(path)
            && let Some(name) = relative.to_str()
            && let Some(size) = omitted_bytes(path, managed_tree(path), path, &mut self.omitted)?
        {
            self.review.before_bytes += size;
            self.review.excluded.push(name.to_owned());
            return Ok(());
        }
        let mut header = Header::new_gnu();
        header.set_metadata(&meta);
        header.set_mode(meta.mode() & 0o777);
        if meta.is_dir() {
            header.set_size(0);
            self.archive
                .append_data(&mut header, relative, io::empty())?;
            for child in entries(path)? {
                self.add(&child)?;
            }
        } else {
            if meta.is_symlink() {
                if relative.starts_with(".git") {
                    return Err(io::Error::other(
                        "This Git directory uses symbolic links. Make a standalone copy first.",
                    ));
                }
                header.set_size(0);
                self.archive
                    .append_link(&mut header, relative, fs::read_link(path)?)?;
            } else if meta.is_file() {
                self.archive
                    .append_data(&mut header, relative, regular(path)?.take(meta.len()))?;
            } else {
                return Err(io::Error::other(format!(
                    "Remove the special file {} before archiving.",
                    relative.display()
                )));
            }
            self.review.before_bytes += meta.len();
            self.review.kept_bytes += meta.len();
            self.review.files += 1;
            if !relative.starts_with(".git")
                && self.review.kept.len() < 5000
                && (personal(path) || relative.ancestors().any(|p| self.ignored.contains(p)))
            {
                self.review
                    .kept
                    .push(relative.to_string_lossy().into_owned());
            }
        }
        Ok(())
    }
}

pub fn pack(root: &Path, share: &str, output: impl Write) -> io::Result<Review> {
    if !root.symlink_metadata()?.is_dir() || !root.join(".git").symlink_metadata()?.is_dir() {
        return Err(io::Error::other(
            "Archive a main checkout with its own Git directory.",
        ));
    }
    for (path, message) in [
        (
            ".git/worktrees",
            "Remove linked worktrees before archiving.",
        ),
        (
            ".git/modules",
            "This copy has submodules. Archive a standalone copy instead.",
        ),
        (".git/shallow", "Fetch the full history before archiving."),
        (
            ".git/objects/info/alternates",
            "This copy borrows Git objects. Make a standalone copy first.",
        ),
        (
            ".git/index.lock",
            "Wait for Git to finish and review the copy again.",
        ),
    ] {
        if root.join(path).try_exists()? {
            return Err(io::Error::other(message));
        }
    }
    if git(root, &["rev-parse", "--verify", "HEAD^{commit}"]).is_err() {
        return Err(io::Error::other(
            "Make a commit or switch to a branch with history before archiving.",
        ));
    }
    let config = git(root, &["config", "--local", "--name-only", "--list", "-z"])?;
    if config.split(|b| *b == 0).any(|key| {
        key == b"extensions.partialclone" || key.ends_with(b".promisor") || key == b"core.worktree"
    }) {
        return Err(io::Error::other(
            "Archive a full clone with its own working directory.",
        ));
    }
    if git(root, &["ls-files", "--stage", "-z"])?
        .split(|b| *b == 0)
        .any(|entry| entry.starts_with(b"160000 "))
    {
        return Err(io::Error::other(
            "This copy has submodules. Archive a standalone copy instead.",
        ));
    }
    let ignored = git(
        root,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-per-directory=.gitignore",
            "--directory",
            "-z",
        ],
    )?;
    let mut snapshot = Snapshot {
        root,
        ignored: ignored
            .split(|b| *b == 0)
            .filter(|p| !p.is_empty())
            .map(|p| PathBuf::from(std::ffi::OsStr::from_bytes(p)))
            .collect(),
        archive: Builder::new(HashWriter::new(output)),
        omitted: HashWriter::new(io::sink()),
        review: Review::default(),
    };
    for child in entries(root)? {
        snapshot.add(&child)?;
    }
    let digest = snapshot.archive.into_inner()?.finish();
    if snapshot.review.excluded.len() > 5000 {
        return Err(io::Error::other(
            "Too many excluded folders to review. Archive a smaller copy.",
        ));
    }
    snapshot.review.fingerprint = crate::sha256_hex(
        format!(
            "{share}:{digest}:{}:{:?}",
            snapshot.omitted.finish(),
            snapshot.review.excluded
        )
        .as_bytes(),
    );
    snapshot.review.files_hash = digest;
    Ok(snapshot.review)
}

pub fn unpack(source: &Path, root: &Path) -> io::Result<Vec<(PathBuf, Permissions)>> {
    let mut directories = vec![];
    let mut parents = HashSet::from([PathBuf::new()]);
    for entry in Archive::new(regular(source)?).entries()? {
        let mut entry = entry?;
        let relative = entry.path()?.into_owned();
        if !relative
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
            || !relative.parent().is_some_and(|p| parents.contains(p))
        {
            return Err(io::Error::other("The archive contains an invalid path."));
        }
        let target = root.join(&relative);
        let mode = Permissions::from_mode(entry.header().mode()? & 0o777);
        match entry.header().entry_type() {
            tar::EntryType::Directory => {
                fs::create_dir(&target)?;
                directories.push((target, mode));
                parents.insert(relative);
            }
            tar::EntryType::Regular => {
                let mut file = File::options()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(target)?;
                if io::copy(&mut entry, &mut file)? != entry.size() {
                    return Err(io::Error::other("The archive is incomplete."));
                }
                let seconds = entry.header().mtime()? as i64;
                let offset = std::time::Duration::from_secs(seconds.unsigned_abs());
                let modified = if seconds < 0 {
                    std::time::UNIX_EPOCH.checked_sub(offset)
                } else {
                    std::time::UNIX_EPOCH.checked_add(offset)
                };
                if let Some(time) = modified {
                    file.set_modified(time)?;
                }
                file.set_permissions(mode)?;
                file.sync_all()?;
            }
            tar::EntryType::Symlink if !relative.starts_with(".git") => {
                symlink(
                    entry
                        .link_name()?
                        .ok_or_else(|| io::Error::other("Missing link target."))?,
                    target,
                )?;
            }
            _ => {
                return Err(io::Error::other(
                    "The archive contains an unsupported file.",
                ));
            }
        }
    }
    Ok(directories)
}
