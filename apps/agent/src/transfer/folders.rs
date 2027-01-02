mod legacy;
mod publication;
mod selection;
use super::access::{Root, Settings};
use crate::{config, protocol::Tier};
use rustix::fs::{
    AtFlags, Dir, Mode, OFlags, RenameFlags, fstatvfs, mkdirat, openat, renameat_with, unlinkat,
};
pub use selection::Omissions;
use selection::{Selection, inspect, unreadable};
pub(crate) use selection::{build_folder, settings as settings_folder};
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, FileTimes, Metadata, Permissions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    time::{SystemTime, UNIX_EPOCH},
};

const CHANGED: &str = "A file changed. Review the transfer again.";
const UNSAFE: &str = "Choose regular files and folders outside .git, build folders and FleetFrog settings. Links can't be sent.";
const LIMIT: &str = "Choose fewer files or a smaller folder.";
const FULL: &str = "Free up space on the receiving machine and try again.";

pub(super) fn git_metadata(name: &str) -> bool {
    let name = name.trim_end_matches([' ', '.']);
    name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case("git~1")
}

fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{206f}'|'\u{feff}')
}

pub fn unsafe_name(part: &str) -> bool {
    matches!(part, "" | "." | "..")
        || git_metadata(part)
        || part.chars().any(|c| invisible(c) || c == '\\')
}

pub(super) fn protected(path: &str) -> bool {
    path.len() > 4096
        || path.split('/').count() > 64
        || path.split('/').any(|part| {
            unsafe_name(part)
                || part.contains(':')
                || part
                    .strip_prefix(".fleetfrog-")
                    .is_some_and(config::is_uuid)
        })
}

const DIR: OFlags = OFlags::DIRECTORY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

pub(super) fn absolute_directory(path: &str) -> io::Result<File> {
    walk(&File::open("/")?, path, false, false)
}

pub(super) fn inside_build_folder(root: &Root, path: &str) -> bool {
    absolute_directory(&root.path)
        .and_then(|dir| walk(&dir, path, false, true))
        .is_err_and(|error| error.kind() == io::ErrorKind::InvalidInput)
}

fn walk(base: &File, path: &str, create: bool, sending: bool) -> io::Result<File> {
    let mut folder = base.try_clone()?;
    for part in path.split('/').filter(|part| !part.is_empty()) {
        if sending && selection::build_folder(&folder, part) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        if part == ".." || part == "." {
            return Err(io::Error::other(UNSAFE));
        }
        let open = || openat(&folder, part, DIR, Mode::empty());
        let next = match open() {
            Err(rustix::io::Errno::NOENT) if create => {
                mkdirat(&folder, part, Mode::RWXU)?;
                open()?
            }
            result => result?,
        };
        let child = File::from(next);
        if selection::settings(&child)? {
            return Err(io::Error::other(UNSAFE));
        }
        folder = child;
    }
    Ok(folder)
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Entry {
    pub name: String,
    pub size: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Item {
    pub path: String,
    pub size: u64,
    pub modified: String,
    pub executable: bool,
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Manifest {
    pub id: String,
    pub source: String,
    pub destination: String,
    pub files: Vec<Item>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct Stamp {
    dev: u64,
    ino: u64,
    size: u64,
    modified: SystemTime,
    ctime: (i64, i64),
}
fn stamp(m: &Metadata) -> io::Result<Stamp> {
    if !m.is_file() || m.nlink() != 1 {
        return Err(io::Error::other(UNSAFE));
    }
    snapshot(m)
}

fn snapshot(m: &Metadata) -> io::Result<Stamp> {
    Ok(Stamp {
        dev: m.dev(),
        ino: m.ino(),
        size: m.len(),
        modified: m.modified()?,
        ctime: (m.ctime(), m.ctime_nsec()),
    })
}

fn open(parent: &File, name: &str) -> io::Result<File> {
    let file: File = openat(
        parent,
        name,
        OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?
    .into();
    let m = file.metadata()?;
    if !(m.is_dir() || m.is_file() && m.nlink() == 1) {
        return Err(io::Error::other(UNSAFE));
    }
    Ok(file)
}

fn entries(folder: &Folder) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    let mut bytes = 0;
    for entry in Dir::read_from(&folder.dir).map_err(|_| UNSAFE)? {
        let entry = entry.map_err(|_| UNSAFE)?;
        let name = entry.file_name().to_str().map_err(|_| UNSAFE)?;
        let Ok(Selection::Included(_, m)) = inspect(folder, name) else {
            continue;
        };
        bytes += name.len();
        if entries.len() >= 20000 || bytes > 2 * 1024 * 1024 {
            return Err(LIMIT.into());
        }
        entries.push(Entry {
            name: name.to_owned(),
            size: m.is_file().then_some(m.len()),
        });
    }
    entries.sort_by(|a, b| (a.size.is_some(), &a.name).cmp(&(b.size.is_some(), &b.name)));
    Ok(entries)
}

pub struct Folder {
    root: Root,
    path: String,
    dir: File,
    sending: bool,
}

impl Folder {
    pub fn new(settings: &Settings, tier: Tier, path: &str) -> Result<Self, String> {
        let (root, path) = settings.folder(tier, path)?;
        let sending = tier == Tier::Send;
        let dir = walk(&root.open()?, &path, false, sending).map_err(|_| UNSAFE)?;
        Ok(Self {
            root,
            path,
            dir,
            sending,
        })
    }

    pub fn path(&self) -> String {
        if self.path.is_empty() {
            self.root.path.clone()
        } else {
            format!("{}/{}", self.root.path, self.path)
        }
    }

    pub fn list(&self) -> Result<Vec<Entry>, String> {
        let mut rows = entries(self)?;
        if !self.sending {
            rows.retain(|e| e.size.is_none())
        }
        Ok(rows)
    }

    fn parent<'a>(&self, path: &'a str, create: bool) -> io::Result<(File, &'a str)> {
        if protected(path) {
            return Err(io::Error::other(UNSAFE));
        }
        let (rest, name) = path.rsplit_once('/').unwrap_or(("", path));
        Ok((walk(&self.dir, rest, create, self.sending)?, name))
    }

    fn file(&self, path: &str) -> io::Result<File> {
        let (parent, name) = self.parent(path, false)?;
        open(&parent, name)
    }
}

pub struct Plan {
    pub manifest: Manifest,
    folder: Folder,
    stamps: Vec<Option<Stamp>>,
    directories: Vec<(String, Stamp)>,
    pub omitted: Omissions,
}

impl Plan {
    pub fn offer(
        folder: Folder,
        id: String,
        names: Vec<String>,
        destination: String,
        legacy_receiver: bool,
    ) -> Result<Self, String> {
        let source = folder.path();
        let mut files = Vec::new();
        let mut stamps = Vec::new();
        let first = names.first().ok_or("Select files to send.")?.clone();
        let mut todo: Vec<_> = names.into_iter().rev().map(|path| (path, true)).collect();
        let mut directories = Vec::new();
        let mut omitted = Omissions::default();
        let mut bytes = todo.iter().map(|(path, _)| path.len()).sum::<usize>();
        let mut total = 0u64;
        let mut seen = std::collections::HashSet::new();
        while let Some((path, direct)) = todo.pop() {
            if bytes > 2 * 1024 * 1024 || seen.len() + todo.len() >= 20000 {
                return Err(LIMIT.into());
            }
            if !seen.insert(path.clone()) {
                return Err("Select each file once.".into());
            }
            let (file, m) = match inspect(&folder, &path).map_err(|_| unreadable(&path))? {
                Selection::Excluded(reason) => {
                    omitted.record(&path, reason, direct)?;
                    continue;
                }
                Selection::Included(file, m) => (file, m),
            };
            if m.is_dir() {
                let children = selection::children(
                    &file,
                    &path,
                    &mut omitted,
                    &mut bytes,
                    20000 - todo.len() - seen.len(),
                )?;
                directories.push((path, snapshot(&m).map_err(|_| CHANGED)?));
                todo.extend(children.into_iter().rev().map(|p| (p, false)));
            } else {
                if legacy_receiver {
                    legacy::check(&path, &file)?;
                }
                total = total
                    .checked_add(m.len())
                    .filter(|v| *v < 1 << 53)
                    .ok_or(LIMIT)?;
                let state = stamp(&m).map_err(|_| UNSAFE)?;
                let modified = state
                    .modified
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| "Choose files modified since 1970.")?
                    .as_nanos()
                    .to_string();
                files.push(Item {
                    path,
                    size: m.len(),
                    modified,
                    executable: m.mode() & 0o111 != 0,
                });
                stamps.push(Some(state));
            }
        }
        if files.is_empty() {
            return Err(omitted.nothing(&first));
        }
        Ok(Self {
            manifest: Manifest {
                id,
                source,
                destination,
                files,
            },
            folder,
            stamps,
            directories,
            omitted,
        })
    }

    pub fn check(folder: Folder, manifest: Manifest) -> Result<Self, String> {
        if manifest.files.is_empty() || manifest.files.len() > 20000 {
            return Err(LIMIT.into());
        }
        let mut stamps = Vec::new();
        let mut total = 0u64;
        for item in &manifest.files {
            total = total
                .checked_add(item.size)
                .filter(|v| *v < 1 << 53)
                .ok_or(LIMIT)?;
            let existing = match folder.file(&item.path) {
                Ok(file) => {
                    let metadata = file.metadata().map_err(|_| unreadable(&item.path))?;
                    if metadata.is_dir() {
                        return Err(format!(
                            "The destination already has a folder called {}. Choose another folder.",
                            item.path
                        ));
                    }
                    Some(stamp(&metadata).map_err(|_| UNSAFE)?)
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(_) => return Err(UNSAFE.into()),
            };
            stamps.push(existing);
        }
        let plan = Self {
            manifest,
            folder,
            stamps,
            directories: Vec::new(),
            omitted: Omissions::default(),
        };
        plan.space(0)?;
        publication::check(&plan.folder.dir, &plan.stamps)?;
        Ok(plan)
    }

    pub fn space(&self, start: usize) -> Result<(), String> {
        let disk = fstatvfs(&self.folder.dir).map_err(|_| "Couldn't check free space.")?;
        let unit = disk.f_frsize.max(1);
        let blocks = self.manifest.files[start..]
            .iter()
            .try_fold(0u64, |n, item| n.checked_add(item.size.div_ceil(unit)))
            .ok_or(FULL)?;
        if blocks > disk.f_bavail {
            return Err(FULL.into());
        }
        Ok(())
    }

    pub fn previous(&self) -> Vec<Option<u64>> {
        self.stamps
            .iter()
            .map(|s| s.as_ref().map(|f| f.size))
            .collect()
    }
    pub fn path(&self) -> String {
        self.folder.path()
    }
    pub fn still_allowed(&self, settings: &Settings, tier: Tier) -> bool {
        settings.roots(tier).contains(&self.folder.root)
            && self
                .folder
                .root
                .checked_directory(std::path::Path::new(&config::config_directory()))
                .and_then(|root| {
                    walk(&root, &self.folder.path, false, self.folder.sending)
                        .map_err(|_| CHANGED.to_string())
                })
                .is_ok_and(|dir| same_file(&self.folder.dir, &dir))
    }

    pub fn check_directories(&self) -> Result<(), String> {
        selection::check_directories(&self.folder, &self.directories)
    }

    pub fn source(&self, i: usize) -> Result<File, String> {
        let file = self
            .folder
            .file(&self.manifest.files[i].path)
            .map_err(|_| {
                format!(
                    "Couldn't read {}. Review the files again.",
                    self.manifest.files[i].path
                )
            })?;
        self.verify(i, &file)?;
        Ok(file)
    }
    pub fn verify(&self, i: usize, file: &File) -> Result<(), String> {
        if self.stamps[i]
            != Some(
                file.metadata()
                    .and_then(|m| stamp(&m))
                    .map_err(|_| CHANGED)?,
            )
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub fn draft(&self, i: usize) -> Result<Draft<'_>, String> {
        let item = &self.manifest.files[i];
        let (parent, name) = self.folder.parent(&item.path, true).map_err(|_| UNSAFE)?;
        let temp = format!(".fleetfrog-{}", crate::actions::trash::random_uuid());
        let file = openat(
            &parent,
            temp.as_str(),
            OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::WRONLY | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|_| "Couldn't create a file in the receiving folder.")?
        .into();
        Ok(Draft {
            folder: &self.folder,
            file,
            parent,
            temp,
            name,
            item,
            previous: self.stamps[i].as_ref(),
        })
    }
}

fn same_file(left: &File, right: &File) -> bool {
    match (left.metadata(), right.metadata()) {
        (Ok(l), Ok(r)) => l.dev() == r.dev() && l.ino() == r.ino(),
        _ => false,
    }
}

pub struct Draft<'a> {
    folder: &'a Folder,
    pub file: File,
    parent: File,
    temp: String,
    name: &'a str,
    item: &'a Item,
    previous: Option<&'a Stamp>,
}

impl Draft<'_> {
    pub fn track(&self) -> Result<(), String> {
        self.file.try_lock().map_err(|_| CHANGED)?;
        let m = self.file.metadata().map_err(|_| CHANGED)?;
        let folder = self.folder.path();
        let parent = match self.item.path.rsplit_once('/') {
            Some((relative, _)) => format!("{folder}/{relative}"),
            None => folder,
        };
        let unfinished = Unfinished {
            parent,
            temp: self.temp.clone(),
            device: m.dev(),
            inode: m.ino(),
        };
        crate::files::replace_private(
            &journal(),
            &serde_json::to_vec(&unfinished).map_err(|_| CHANGED)?,
        )
        .map_err(|_| FULL.into())
    }
    pub fn commit(mut self) -> Result<(), String> {
        let modified = UNIX_EPOCH
            .checked_add(std::time::Duration::from_nanos(
                self.item.modified.parse().map_err(|_| CHANGED)?,
            ))
            .ok_or(CHANGED)?;
        let mode = if self.item.executable { 0o700 } else { 0o600 };
        self.file
            .flush()
            .and_then(|()| self.file.set_permissions(Permissions::from_mode(mode)))
            .and_then(|()| self.file.set_times(FileTimes::new().set_modified(modified)))
            .and_then(|()| self.file.sync_all())
            .map_err(|_| FULL)?;
        let (expected_parent, _) = self
            .folder
            .parent(&self.item.path, false)
            .map_err(|_| CHANGED)?;
        if !same_file(&expected_parent, &self.parent) {
            return Err(CHANGED.into());
        }
        let draft = open(&self.parent, &self.temp).map_err(|_| CHANGED)?;
        if !same_file(&draft, &self.file)
            || draft.metadata().map_err(|_| CHANGED)?.len() != self.item.size
        {
            return Err(CHANGED.into());
        }
        let flags = if let Some(previous) = self.previous {
            let current = open(&self.parent, self.name)
                .and_then(|f| f.metadata())
                .and_then(|m| stamp(&m))
                .map_err(|_| CHANGED)?;
            if &current != previous {
                return Err(CHANGED.into());
            }
            RenameFlags::EXCHANGE
        } else {
            RenameFlags::NOREPLACE
        };
        renameat_with(
            &self.parent,
            self.temp.as_str(),
            &self.parent,
            self.name,
            flags,
        )
        .map_err(|err| publication::message(err, flags))?;
        if let Some(previous) = self.previous {
            let old = open(&self.parent, &self.temp).and_then(|f| f.metadata());
            if !old.is_ok_and(|m| {
                m.dev() == previous.dev
                    && m.ino() == previous.ino
                    && m.len() == previous.size
                    && m.modified().ok() == Some(previous.modified)
            }) {
                let saved = std::mem::take(&mut self.temp);
                return Err(format!(
                    "A file changed during replacement. The original is beside it as {saved}."
                ));
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct Unfinished {
    parent: String,
    temp: String,
    device: u64,
    inode: u64,
}

fn journal() -> String {
    crate::paths::join(&config::config_directory(), "unfinished-transfer.json")
}

impl Unfinished {
    fn clean(&self) -> io::Result<()> {
        if !self.parent.starts_with('/')
            || !self
                .temp
                .strip_prefix(".fleetfrog-")
                .is_some_and(config::is_uuid)
        {
            return Err(io::Error::other(UNSAFE));
        }
        let parent = absolute_directory(&self.parent)?;
        let file = open(&parent, &self.temp)?;
        let m = file.metadata()?;
        if m.is_file() && m.dev() == self.device && m.ino() == self.inode && file.try_lock().is_ok()
        {
            unlinkat(&parent, self.temp.as_str(), AtFlags::empty())?;
        }
        Ok(())
    }
}

pub fn recover() {
    let path = journal();
    if let Ok(data) = std::fs::read(&path)
        && let Ok(record) = serde_json::from_slice::<Unfinished>(&data)
    {
        let _ = record.clean();
    }
}

impl Drop for Draft<'_> {
    fn drop(&mut self) {
        if !self.temp.is_empty() {
            let _ = unlinkat(&self.parent, self.temp.as_str(), AtFlags::empty());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;
    use std::{fs, os::unix::fs::symlink};
    fn folder(home: &Sandbox) -> Folder {
        let root = Root::new(&home.path("")).unwrap();
        Folder {
            dir: root.open().unwrap(),
            sending: true,
            root,
            path: String::new(),
        }
    }
    fn offer(home: &Sandbox, name: &str) -> Result<Plan, String> {
        Plan::offer(
            folder(home),
            "id".into(),
            vec![name.into()],
            ".".into(),
            false,
        )
    }

    #[test]
    fn the_update_message_names_the_first_incompatible_selection() {
        let home = Sandbox::new();
        let names = ["readme", ".env", "credentials.json"];
        for name in names {
            fs::write(home.path(name), "fixture").unwrap();
        }
        let error = Plan::offer(
            folder(&home),
            "id".into(),
            names.map(String::from).into(),
            ".".into(),
            true,
        )
        .err()
        .unwrap();
        assert!(error.contains(".env"));
    }

    #[test]
    fn an_older_receiver_can_still_take_ordinary_files_and_keynote_presentations() {
        let home = Sandbox::new();
        let older = |name: &str| {
            Plan::offer(
                folder(&home),
                "id".into(),
                vec![name.into()],
                ".".into(),
                true,
            )
        };
        fs::create_dir(home.path("app")).unwrap();
        fs::write(home.path("app/readme"), "ordinary").unwrap();
        assert_eq!(older("app").unwrap().manifest.files.len(), 1);
        for name in ["app/.env", "app/credentials.json", "app/slides.key"] {
            fs::write(home.path(name), "fixture").unwrap();
            let error = older("app").err().unwrap();
            assert!(
                error.contains("Update the receiving agent before sending") && error.contains(name)
            );
            assert_eq!(offer(&home, "app").unwrap().manifest.files.len(), 2);
            fs::remove_file(home.path(name)).unwrap();
        }
        let mut data = Vec::new();
        let mut archive = rawzip::ZipArchiveWriter::new(&mut data);
        let (mut entry, config) = archive.new_file("Index/Document.iwa").start().unwrap();
        let mut writer = config.wrap(&mut entry);
        writer.write_all(b"test document").unwrap();
        let (_, descriptor) = writer.finish().unwrap();
        entry.finish(descriptor).unwrap();
        archive.finish().unwrap();
        let name = "Slides.KEY";
        fs::write(home.path(name), data).unwrap();
        assert!(older(name).is_ok());
    }

    #[test]
    fn listing_and_sending_agree_on_project_files() {
        let home = Sandbox::new();
        let out = Sandbox::new();
        let names = [
            ".DS_Store",
            ".env",
            ".gitignore",
            "Slides.key",
            "auth.json",
            "index",
            "node_modules",
        ];
        for name in names {
            fs::write(home.path(name), "fixture").unwrap();
        }
        fs::write(home.path(".git"), "gitdir: elsewhere").unwrap();
        symlink(home.path("index"), home.path("link")).unwrap();
        fs::write(out.path("outside"), "outside").unwrap();
        fs::hard_link(out.path("outside"), home.path("hard")).unwrap();
        fs::create_dir(home.path(".next-dev")).unwrap();
        fs::write(home.path(".next-dev/cache"), "generated").unwrap();
        let entries = folder(&home).list().unwrap();
        assert_eq!(
            entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            names
        );
        for name in names {
            let send = offer(&home, name).unwrap();
            let receive = Plan::check(folder(&out), send.manifest).unwrap();
            let mut draft = receive.draft(0).unwrap();
            draft.file.write_all(b"fixture").unwrap();
            draft.commit().unwrap();
            assert_eq!(fs::read(out.path(name)).unwrap(), b"fixture");
        }
        assert!(
            offer(&home, ".next-dev/cache")
                .err()
                .unwrap()
                .contains("build folder")
        );
        for name in ["link", "hard", ".next-dev", ".git"] {
            assert!(offer(&home, name).is_err(), "{name}");
        }
    }

    #[test]
    fn folders_skip_git_and_recognised_build_trees_before_counting() {
        let home = Sandbox::new();
        for path in [
            "project/.git",
            "project/.data",
            "project/node_modules",
            "project/build",
            "project/.venv",
        ] {
            fs::create_dir_all(home.path(path)).unwrap();
            fs::write(home.path(&format!("{path}/item")), "data").unwrap();
        }
        fs::write(home.path("project/package.json"), "{}").unwrap();
        let mut bytes = 0;
        let mut omitted = Omissions::default();
        assert_eq!(
            selection::children(
                &File::open(home.path("project")).unwrap(),
                "project",
                &mut omitted,
                &mut bytes,
                3
            )
            .unwrap()
            .len(),
            3
        );
        let plan = offer(&home, "project").unwrap();
        assert_eq!(
            plan.manifest
                .files
                .iter()
                .map(|f| f.path.as_str())
                .collect::<Vec<_>>(),
            [
                "project/.data/item",
                "project/.venv/item",
                "project/package.json"
            ]
        );
        assert_eq!(serde_json::to_value(&plan.omitted).unwrap()["count"], 3);
        plan.check_directories().unwrap();
        fs::write(home.path("project/added"), "new").unwrap();
        assert!(plan.check_directories().is_err());
    }

    #[test]
    fn neither_side_accepts_git_metadata_or_unsafe_paths() {
        let home = Sandbox::new();
        fs::write(home.path("file"), "test").unwrap();
        let mut manifest = offer(&home, "file").unwrap().manifest;
        for name in [
            "../file",
            "/file",
            "./file",
            "a//file",
            "a/../file",
            ".git",
            "a/.GIT/config",
            "a/git~1/config",
            "a/.git. /file",
            "a/.g\u{200c}it",
            "a\\file",
            "a:file",
        ] {
            assert!(protected(name), "{name}");
            manifest.files[0].path = name.to_owned();
            assert!(
                Plan::check(folder(&home), manifest.clone()).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn all_excluded_and_unreadable_files_are_named_and_exclusions_are_bounded() {
        let home = Sandbox::new();
        fs::create_dir(home.path("build")).unwrap();
        for i in 0..120 {
            symlink("elsewhere", home.path(&format!("build/link{i}"))).unwrap();
        }
        let error = offer(&home, "build").err().unwrap();
        assert!(error.contains("build/link0") && error.contains("link"));
        fs::write(home.path("build/tool"), "run").unwrap();
        let plan = offer(&home, "build").unwrap();
        let omitted = serde_json::to_value(plan.omitted).unwrap();
        assert_eq!(omitted["count"], 120);
        assert_eq!(omitted["items"].as_array().unwrap().len(), 100);
        assert!(
            offer(&home, "missing")
                .err()
                .unwrap()
                .contains("Couldn't read missing")
        );
        fs::set_permissions(home.path("build/tool"), Permissions::from_mode(0o000)).unwrap();
        if File::open(home.path("build/tool")).is_err() {
            assert!(
                offer(&home, "build")
                    .err()
                    .unwrap()
                    .contains("Couldn't read build/tool")
            );
        }
    }

    #[test]
    fn rejects_changes_since_review_and_only_publishes_finished_files() {
        let home = Sandbox::new();
        let out = Sandbox::new();
        fs::write(home.path("tool"), "new").unwrap();
        let send = offer(&home, "tool").unwrap();
        let receive = || Plan::check(folder(&out), send.manifest.clone()).unwrap();
        let first = receive();
        let mut draft = first.draft(0).unwrap();
        draft.file.write_all(b"n").unwrap();
        drop(draft);
        assert_eq!(fs::read_dir(out.path("")).unwrap().count(), 0);
        let write = |plan: &Plan| {
            let mut draft = plan.draft(0).unwrap();
            draft.file.write_all(b"new").unwrap();
            draft.commit()
        };
        fs::write(out.path("tool"), "old").unwrap();
        assert!(write(&first).is_err());
        let replace = receive();
        assert_eq!(replace.previous(), vec![Some(3)]);
        fs::write(out.path("tool"), "changed").unwrap();
        assert!(write(&replace).is_err());
        assert_eq!(fs::read(out.path("tool")).unwrap(), b"changed");
        write(&receive()).unwrap();
        assert_eq!(fs::read(out.path("tool")).unwrap(), b"new");
        fs::write(home.path("tool"), "changed").unwrap();
        assert!(send.source(0).is_err());
    }

    #[test]
    fn moving_a_subfolder_cannot_redirect_publication() {
        let home = Sandbox::new();
        let out = Sandbox::new();
        let elsewhere = Sandbox::new();
        fs::create_dir(home.path("bin")).unwrap();
        fs::write(home.path("bin/tool"), "new").unwrap();
        let plan = Plan::check(folder(&out), offer(&home, "bin").unwrap().manifest).unwrap();
        let mut draft = plan.draft(0).unwrap();
        draft.file.write_all(b"new").unwrap();
        fs::rename(out.path("bin"), elsewhere.path("bin")).unwrap();
        fs::create_dir(out.path("bin")).unwrap();
        assert!(draft.commit().is_err());
        assert_eq!(fs::read_dir(elsewhere.path("bin")).unwrap().count(), 0);
    }

    #[test]
    fn restart_recovers_only_a_matching_abandoned_draft() {
        let home = Sandbox::new();
        let temp = format!(".fleetfrog-{}", crate::actions::trash::random_uuid());
        let file = File::create(home.path(&temp)).unwrap();
        file.try_lock().unwrap();
        let m = file.metadata().unwrap();
        let mut record = Unfinished {
            temp: temp.clone(),
            parent: home.path(""),
            device: m.dev(),
            inode: m.ino(),
        };
        record.clean().unwrap();
        assert!(fs::exists(home.path(&temp)).unwrap());
        file.unlock().unwrap();
        record.inode += 1;
        record.clean().unwrap();
        assert!(fs::exists(home.path(&temp)).unwrap());
        record.inode -= 1;
        record.clean().unwrap();
        assert!(!fs::exists(home.path(&temp)).unwrap());
    }

    #[test]
    fn a_new_link_cannot_redirect_a_write_and_an_oversized_copy_is_refused() {
        let home = Sandbox::new();
        let out = Sandbox::new();
        fs::create_dir(home.path("bin")).unwrap();
        fs::write(home.path("bin/tool"), "new").unwrap();
        let mut manifest = offer(&home, "bin").unwrap().manifest;
        let receive = Plan::check(folder(&out), manifest.clone()).unwrap();
        symlink(home.path("bin"), out.path("bin")).unwrap();
        assert!(receive.draft(0).is_err());
        assert!(Plan::check(folder(&out), manifest.clone()).is_err());
        manifest.files[0].path = "big".into();
        manifest.files[0].size = (1 << 53) - 1;
        assert!(Plan::check(folder(&out), manifest).is_err());
    }
}
