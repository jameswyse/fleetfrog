use super::access::{Root, Settings};
use crate::{config, protocol::Tier};
use rustix::fs::{
    AtFlags, Dir, Mode, OFlags, RenameFlags, fstatvfs, mkdirat, openat, renameat_with, unlinkat,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{File, FileTimes, Metadata, Permissions},
    io::{self, Write},
    os::unix::fs::{FileExt, MetadataExt, PermissionsExt},
    time::{SystemTime, UNIX_EPOCH},
};

const CHANGED: &str = "A file changed. Review the transfer again.";
const UNSAFE: &str = "Choose ordinary files and folders outside hidden folders, sign-in files, keys and FleetFrog settings. Links can't be sent.";
const LIMIT: &str = "Choose fewer files or a smaller folder.";
const FULL: &str = "Free up space on the receiving machine and try again.";

fn secret(part: &str) -> bool {
    let name = part.to_lowercase();
    name.starts_with('.')
        || name.starts_with("id_")
        || name.starts_with("fleetfrog-") && name.ends_with(".json")
        || matches!(
            name.as_str(),
            "agent.json"
                | "client.json"
                | "transfers.json"
                | "policy.json"
                | "auth.json"
                | "auth.toml"
                | "auth.yaml"
                | "auth.yml"
                | "oauth.json"
                | "access_token"
                | "token"
                | "secrets"
                | "shadow"
                | "passwd"
                | "keychain"
                | "login.keyring"
                | "identity"
                | "netrc"
                | "key.json"
                | "azureprofile.json"
                | "login data for account"
                | "web data"
                | "cookies.binarycookies"
                | "keyring"
                | "keyrings"
                | "oauth_tokens.json"
                | "client_secret.json"
                | "access_tokens.json"
                | "credentials"
                | "credentials.json"
                | "credentials.db"
                | "cookies"
                | "cookies.sqlite"
                | "login data"
                | "logins.json"
                | "key4.db"
                | "keychains"
                | "secrets.json"
                | "token.json"
                | "tokens.json"
                | "passwords.csv"
                | "application_default_credentials.json"
                | "authorized_keys"
                | "hosts.yml"
                | "kubeconfig"
                | "private-key"
                | "git~1"
        )
        || [
            "pem",
            "der",
            "kdb",
            "keyring",
            "jwk",
            "jwks",
            "agekey",
            "keytab",
            "pkcs8",
            "pkcs12",
            "key",
            "p8",
            "p12",
            "pfx",
            "ppk",
            "jks",
            "kdbx",
            "keystore",
            "keychain",
            "keychain-db",
            "ovpn",
            "gpg",
            "asc",
        ]
        .iter()
        .any(|suffix| name.rsplit_once('.').is_some_and(|(_, ext)| ext == *suffix))
        || name.contains("credential")
        || name.contains("password")
        || name.contains("client_secret")
        || name.contains("private-key")
        || name.starts_with("ssh_host_")
        || name.starts_with("secrets.")
        || name.contains("private_key")
        || name.contains("service-account")
}

pub fn protected(path: &str) -> bool {
    path.len()>4096 || path.split('/').count()>64 || path.split('/').any(|part|
        part.is_empty() || part.contains(['\\',':']) || part.chars().any(|c|c.is_control() || matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{206f}'|'\u{feff}')) || secret(part))
}

const DIR: OFlags = OFlags::DIRECTORY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

pub fn directory(base: &File, path: &str, create: bool) -> io::Result<File> {
    let mut folder = base.try_clone()?;
    for part in path.split('/').filter(|part| !part.is_empty()) {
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
        folder = next.into();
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

fn check_header(file: &File) -> Result<(), String> {
    let mut buffer = [0; 8192];
    let len = file.read_at(&mut buffer, 0).map_err(|_| UNSAFE)?;
    let data = String::from_utf8_lossy(&buffer[..len]);
    for marker in [
        "PRIVATE KEY-----",
        "PRIVATE KEY BLOCK-----",
        "PuTTY-User-Key-File-",
        "AGE-SECRET-KEY-",
        "openssh-key-v1",
        "aws_secret_access_key",
        "\"refresh_token\"",
        "\"private_key\"",
        "\"access_token\"",
        "\"client_secret\"",
        "\"certificatePem\"",
        "\"agentUrl\"",
    ] {
        if data.contains(marker) {
            return Err(UNSAFE.into());
        }
    }
    Ok(())
}

fn entries(dir: &File, strict: bool) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    let mut bytes = 0;
    for entry in Dir::read_from(dir).map_err(|_| UNSAFE)? {
        let entry = entry.map_err(|_| UNSAFE)?;
        let name = entry.file_name().to_str().map_err(|_| UNSAFE)?;
        if name == "." || name == ".." || name == ".DS_Store" {
            continue;
        }
        let child = if protected(name) {
            None
        } else {
            open(dir, name).ok()
        };
        let Some(child) = child else {
            if strict {
                return Err(UNSAFE.into());
            }
            continue;
        };
        let m = child.metadata().map_err(|_| UNSAFE)?;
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
}

impl Folder {
    pub fn new(settings: &Settings, tier: Tier, path: &str) -> Result<Self, String> {
        let (root, path) = settings.folder(tier, path)?;
        let dir = directory(&root.open()?, &path, false).map_err(|_| UNSAFE)?;
        if let Ok(config) = std::fs::metadata(config::config_directory()) {
            let m = dir.metadata().map_err(|_| UNSAFE)?;
            if m.dev() == config.dev() && m.ino() == config.ino() {
                return Err(UNSAFE.into());
            }
        }
        Ok(Self { root, path, dir })
    }

    pub fn path(&self) -> String {
        if self.path.is_empty() {
            self.root.path.clone()
        } else {
            format!("{}/{}", self.root.path, self.path)
        }
    }

    pub fn list(&self, send: bool) -> Result<Vec<Entry>, String> {
        let mut rows = entries(&self.dir, false)?;
        if !send {
            rows.retain(|e| e.size.is_none())
        }
        Ok(rows)
    }

    fn parent<'a>(&self, path: &'a str, create: bool) -> io::Result<(File, &'a str)> {
        if protected(path) {
            return Err(io::Error::other(UNSAFE));
        }
        let (rest, name) = path.rsplit_once('/').unwrap_or(("", path));
        Ok((directory(&self.dir, rest, create)?, name))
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
}

impl Plan {
    pub fn offer(
        folder: Folder,
        id: String,
        names: Vec<String>,
        destination: String,
    ) -> Result<Self, String> {
        let source = folder.path();
        let mut files = Vec::new();
        let mut stamps = Vec::new();
        let mut todo = names;
        let mut bytes = todo.iter().map(String::len).sum::<usize>();
        let mut total = 0u64;
        let mut seen = std::collections::HashSet::new();
        while let Some(path) = todo.pop() {
            if bytes > 2 * 1024 * 1024 || seen.len() + todo.len() >= 20000 {
                return Err(LIMIT.into());
            }
            if !seen.insert(path.clone()) {
                return Err("Select each file once.".into());
            }
            let file = folder.file(&path).map_err(|_| UNSAFE)?;
            let m = file.metadata().map_err(|_| UNSAFE)?;
            if m.is_dir() {
                let children = entries(&file, true)?;
                if children.len() + todo.len() + seen.len() > 20000 {
                    return Err(LIMIT.into());
                }
                for entry in children.into_iter().rev() {
                    bytes += path.len() + 1 + entry.name.len();
                    if bytes > 2 * 1024 * 1024 {
                        return Err(LIMIT.into());
                    }
                    todo.push(format!("{path}/{}", entry.name));
                }
            } else {
                check_header(&file)?;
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
            return Err("Choose at least one file or a folder containing files.".into());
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
                    check_header(&file)?;
                    Some(stamp(&file.metadata().map_err(|_| UNSAFE)?).map_err(|_| UNSAFE)?)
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
        };
        plan.space(0)?;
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
                .open()
                .and_then(|root| {
                    directory(&root, &self.folder.path, false).map_err(|_| CHANGED.to_string())
                })
                .is_ok_and(|dir| same_file(&self.folder.dir, &dir))
    }

    pub fn source(&self, i: usize) -> Result<File, String> {
        let file = self
            .folder
            .file(&self.manifest.files[i].path)
            .map_err(|_| CHANGED)?;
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
        .map_err(|_| CHANGED)?;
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
        let parent = directory(
            &File::open("/")?,
            self.parent.trim_start_matches('/'),
            false,
        )?;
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
            root,
            path: String::new(),
        }
    }
    fn offer(home: &Sandbox, name: &str) -> Result<Plan, String> {
        Plan::offer(folder(home), "id".into(), vec![name.into()], ".".into())
    }

    #[test]
    fn private_files_and_links_are_refused_inside_a_tree_too() {
        let home = Sandbox::new();
        fs::create_dir(home.path("bundle")).unwrap();
        fs::write(home.path("bundle/build"), "ok").unwrap();
        assert!(offer(&home, "bundle").is_ok());
        for name in [
            "../etc/passwd",
            "/etc/passwd",
            ".ssh/key",
            "folder/.env",
            "access_token",
            "AUTH.JSON",
            "config.pem",
            "key.p12",
            "ID_ED25519",
            "agent.json",
            "transfers.json",
            "credentials.json",
            "cookies.sqlite",
            "Login Data",
            "keychain-db.keychain-db",
            "bundle/../build",
        ] {
            assert!(protected(name), "{name}");
        }
        fs::write(
            home.path("bundle/unnamed"),
            "-----BEGIN OPENSSH PRIVATE KEY-----",
        )
        .unwrap();
        assert!(offer(&home, "bundle").is_err());
        fs::write(home.path("bundle/unnamed"), "ok").unwrap();
        symlink(home.path("bundle/build"), home.path("bundle/link")).unwrap();
        assert!(offer(&home, "bundle").is_err());
        fs::hard_link(home.path("bundle/build"), home.path("hard")).unwrap();
        assert!(offer(&home, "hard").is_err());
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
        drop(file);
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
