use std::collections::BTreeSet;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use rustix::fs::{CWD, RenameFlags, renameat_with};

use super::disk::{self, Folder, Found};
use super::record::Record;
use super::{Item, SkillFile, State, is_instruction_file};

pub const SKILLS: &str = ".agents/skills";
const STAGING: &str = ".agents/.fleetfrog";
const PARTIAL: &str = ".part";
const PREPARED: &str = "prepared";

fn failure(error: &io::Error) -> String {
    format!("Couldn't update the files: {error}")
}

pub enum Plan {
    Keep(State),
    Record,
    Forget,
    Remove,
    Install,
    Update,
}

pub enum Stopped {
    Failed(io::Error),
    Edited(String),
    InTheWay(PathBuf),
}

impl From<io::Error> for Stopped {
    fn from(error: io::Error) -> Self {
        Self::Failed(error)
    }
}

pub struct Home<'a>(pub &'a Path);

pub struct Staging(PathBuf);

impl Staging {
    pub fn open<'a>(
        home: &Home,
        needed: impl IntoIterator<Item = &'a SkillFile>,
    ) -> Result<Self, String> {
        let relative = crate::instance::named(STAGING);

        match disk::folder(home.0, Path::new(&relative)).map_err(|error| failure(&error))? {
            Folder::Blocked(blocked) => Err(format!(
                "{} is a link or a file. Replace it with a folder.",
                home.shorten(&blocked)
            )),
            Folder::Missing => Ok(Self(home.0.join(relative))),
            Folder::Real => {
                let staging = Self(home.0.join(relative));
                let needed = needed
                    .into_iter()
                    .flat_map(|file| [file.checksum.clone(), staging.partial_name(file)])
                    .collect();

                staging
                    .keep_only(&needed)
                    .map(|()| staging)
                    .map_err(|error| failure(&error))
            }
        }
    }

    fn keep_only(&self, names: &BTreeSet<String>) -> io::Result<()> {
        for entry in std::fs::read_dir(&self.0)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let needed = entry
                .file_name()
                .to_str()
                .is_some_and(|name| names.contains(name));

            if kind.is_dir() {
                std::fs::remove_dir_all(entry.path())?;
            } else if !kind.is_file() || !needed {
                std::fs::remove_file(entry.path())?;
            }
        }

        Ok(())
    }

    fn partial_name(&self, file: &SkillFile) -> String {
        format!("{}{PARTIAL}", file.checksum)
    }

    fn partial(&self, file: &SkillFile, create: bool) -> io::Result<std::fs::File> {
        OpenOptions::new()
            .append(true)
            .create(create)
            .custom_flags(libc::O_NOFOLLOW)
            .open(self.0.join(self.partial_name(file)))
    }

    pub fn downloaded(&self, file: &SkillFile) -> io::Result<Option<u64>> {
        let whole = self.0.join(&file.checksum);

        if whole.is_file() {
            return Ok(None);
        }

        std::fs::create_dir_all(&self.0)?;

        let partial = self.0.join(self.partial_name(file));
        let have = self.partial(file, true)?.metadata()?.len();

        if have < file.size {
            return Ok(Some(have));
        }

        if have == file.size && disk::hash(&partial)? == file.checksum {
            std::fs::rename(&partial, &whole)?;
            return Ok(None);
        }

        std::fs::remove_file(&partial)?;
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the hub sent different contents",
        ))
    }

    pub fn append(&self, file: &SkillFile, piece: &[u8]) -> io::Result<()> {
        self.partial(file, false)?.write_all(piece)
    }

    fn prepare(&self, file: &SkillFile, to: &Path) -> io::Result<()> {
        let whole = self.0.join(&file.checksum);
        let contents = std::fs::read(&whole)?;

        if contents.len() as u64 != file.size || crate::sha256_hex(&contents) != file.checksum {
            std::fs::remove_file(&whole)?;
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "a downloaded file changed",
            ));
        }

        if let Some(folder) = to.parent() {
            std::fs::create_dir_all(folder)?;
        }

        let mut prepared = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(if file.executable { 0o777 } else { 0o666 })
            .open(to)?;

        prepared.write_all(&contents)?;
        prepared.sync_all()
    }

    fn new_path(&self) -> PathBuf {
        self.0.join(PREPARED).join(crate::random_suffix())
    }

    pub fn clear(self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    Ok(renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)?)
}

fn named<'a>(files: &'a [SkillFile], path: &str) -> Option<&'a SkillFile> {
    files.iter().find(|file| file.path == path)
}

fn named_in_any_case<'a>(files: &'a [SkillFile], path: &str) -> Option<&'a SkillFile> {
    let path = path.to_lowercase();
    files.iter().find(|file| file.path.to_lowercase() == path)
}

fn swaps_with_folder(versions: &[Item], path: &str) -> bool {
    let inside = |path: &str, folder: &str| {
        path.strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
    };

    versions
        .iter()
        .flat_map(|version| &version.files)
        .any(|file| inside(&file.path, path) || inside(path, &file.path))
}

fn known(versions: &[Item], path: &str) -> bool {
    versions
        .iter()
        .any(|version| named(&version.files, path).is_some())
}

fn paths<'a>(versions: &'a [Item], wanted: &'a [SkillFile]) -> BTreeSet<&'a str> {
    versions
        .iter()
        .flat_map(|version| &version.files)
        .chain(wanted)
        .map(|file| file.path.as_str())
        .collect()
}

pub fn relative_folder(name: &str) -> PathBuf {
    match name {
        "AGENTS.md" => ".agents".into(),
        "CLAUDE.md" => ".claude".into(),
        skill => Path::new(SKILLS).join(skill),
    }
}

impl Home<'_> {
    pub fn has(&self, name: &str) -> bool {
        let entry = if is_instruction_file(name) {
            name
        } else {
            "SKILL.md"
        };

        self.0.join(relative_folder(name)).join(entry).exists()
    }

    fn is_one_file(&self, name: &str, path: &str, other: &str) -> bool {
        let folder = self.0.join(relative_folder(name));

        match (
            std::fs::symlink_metadata(folder.join(path)),
            std::fs::symlink_metadata(folder.join(other)),
        ) {
            (Ok(one), Ok(other)) => one.dev() == other.dev() && one.ino() == other.ino(),
            _ => false,
        }
    }

    fn is_ours(&self, name: &str, path: &str, found: &Found, versions: &[Item]) -> bool {
        versions.iter().any(|version| {
            found.is(named(&version.files, path))
                || named_in_any_case(&version.files, path).is_some_and(|earlier| {
                    found.is(Some(earlier)) && self.is_one_file(name, &earlier.path, path)
                })
        })
    }

    pub fn shorten(&self, path: &Path) -> String {
        path.strip_prefix(self.0).map_or_else(
            |_| path.to_string_lossy().into_owned(),
            |rest| format!("~/{}", rest.to_string_lossy()),
        )
    }

    fn find(
        &self,
        name: &str,
        path: &str,
        versions: &[Item],
        wanted: Option<&SkillFile>,
    ) -> io::Result<Found> {
        let sizes: Vec<u64> = versions
            .iter()
            .filter_map(|version| named_in_any_case(&version.files, path))
            .chain(wanted)
            .map(|file| file.size)
            .collect();

        disk::find(self.0, &relative_folder(name).join(path), &sizes)
    }

    pub fn plan(&self, name: &str, wanted: Option<&Item>, versions: &[Item]) -> io::Result<Plan> {
        let relative = relative_folder(name);
        let in_the_way = |path: &Path| {
            Plan::Keep(State::InTheWay {
                paths: vec![self.shorten(path)],
            })
        };

        match (disk::folder(self.0, &relative)?, wanted) {
            (Folder::Blocked(path), Some(_)) => return Ok(in_the_way(&path)),
            (Folder::Blocked(_) | Folder::Missing, None) => return Ok(Plan::Forget),
            (Folder::Missing, Some(_)) => return Ok(Plan::Install),
            (Folder::Real, _) => {}
        }

        let files = wanted.map_or(&[][..], |item| &item.files);
        let mut edited = Vec::new();
        let mut blocking = Vec::new();
        let mut complete = true;

        for path in paths(versions, files) {
            let want = named(files, path);
            let found = self.find(name, path, versions, want)?;

            if is_instruction_file(name) && matches!(found, Found::Missing) {
                return Ok(if want.is_some() {
                    Plan::Install
                } else {
                    Plan::Forget
                });
            }

            if found.is(want) {
                continue;
            }

            complete = false;

            let ours = self.is_ours(name, path, &found, versions)
                || matches!(found, Found::Other) && swaps_with_folder(versions, path)
                || matches!(found, Found::Missing) && versions.is_empty();

            if !ours {
                if known(versions, path) {
                    &mut edited
                } else {
                    &mut blocking
                }
                .push(path.to_string());
            }
        }

        if wanted.is_none() {
            return Ok(if edited.is_empty() {
                Plan::Remove
            } else {
                Plan::Forget
            });
        }

        if complete {
            return Ok(Plan::Record);
        }

        let folder = self.0.join(relative);

        if versions.is_empty() {
            return Ok(if blocking.is_empty() {
                Plan::Install
            } else {
                in_the_way(&if is_instruction_file(name) {
                    folder.join(name)
                } else {
                    folder
                })
            });
        }

        Ok(if !edited.is_empty() {
            Plan::Keep(State::Edited { files: edited })
        } else if !blocking.is_empty() {
            Plan::Keep(State::InTheWay {
                paths: blocking
                    .iter()
                    .map(|path| self.shorten(&folder.join(path)))
                    .collect(),
            })
        } else {
            Plan::Update
        })
    }

    pub fn needs<'a>(&self, item: &'a Item, versions: &[Item]) -> io::Result<Vec<&'a SkillFile>> {
        match self.plan(&item.name, Some(item), versions)? {
            Plan::Install | Plan::Update => self.missing(item, versions),
            _ => Ok(Vec::new()),
        }
    }

    fn missing<'a>(&self, item: &'a Item, versions: &[Item]) -> io::Result<Vec<&'a SkillFile>> {
        let mut missing = Vec::new();

        for file in &item.files {
            let moves_case = versions.iter().any(|version| {
                named(&version.files, &file.path).is_none()
                    && named_in_any_case(&version.files, &file.path).is_some()
            });

            if moves_case
                || !self
                    .find(&item.name, &file.path, versions, Some(file))?
                    .is(Some(file))
            {
                missing.push(file);
            }
        }

        Ok(missing)
    }

    pub fn settle(
        &self,
        name: &str,
        wanted: Option<&Item>,
        record: &mut Record,
        staging: &Result<Staging, String>,
    ) -> Result<State, String> {
        let versions = record.versions(name).to_vec();
        let plan = self
            .plan(name, wanted, &versions)
            .map_err(|error| failure(&error))?;

        let settled = match (plan, wanted) {
            (Plan::Keep(state), _) => return Ok(state),
            (Plan::Record, Some(item)) => record.finish(item).map_err(Stopped::from),
            (Plan::Install, Some(item)) => {
                let staging = staging.as_ref().map_err(Clone::clone)?;

                record
                    .start(item)
                    .map_err(Stopped::from)
                    .and_then(|()| self.install(item, staging))
                    .and_then(|()| Ok(record.finish(item)?))
            }
            (Plan::Update, Some(item)) => {
                let staging = staging.as_ref().map_err(Clone::clone)?;

                record
                    .start(item)
                    .map_err(Stopped::from)
                    .and_then(|()| self.update(item, &versions, staging))
                    .and_then(|()| Ok(record.finish(item)?))
            }
            (Plan::Remove, _) => self
                .remove(name, &versions, |_| true)
                .and_then(|()| Ok(record.forget(name)?)),
            (Plan::Forget, _) => record.forget(name).map_err(Stopped::from),
            (Plan::Record | Plan::Install | Plan::Update, None) => Ok(()),
        };

        match settled {
            Ok(()) => Ok(State::Installed),
            Err(Stopped::Edited(path)) => Ok(State::Edited { files: vec![path] }),
            Err(Stopped::InTheWay(path)) => Ok(State::InTheWay {
                paths: vec![self.shorten(&path)],
            }),
            Err(Stopped::Failed(error)) => Err(failure(&error)),
        }
    }

    fn install(&self, item: &Item, staging: &Staging) -> Result<(), Stopped> {
        let target = self.0.join(relative_folder(&item.name));

        if is_instruction_file(&item.name) || std::fs::symlink_metadata(&target).is_ok() {
            return self.update(item, &[], staging);
        }

        let prepared = staging.new_path();

        for file in &item.files {
            staging.prepare(file, &prepared.join(&file.path))?;
        }

        std::fs::create_dir_all(self.0.join(SKILLS))?;
        move_without_replacing(&prepared, &target).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                Stopped::InTheWay(target)
            } else {
                error.into()
            }
        })
    }

    pub fn update(&self, item: &Item, versions: &[Item], staging: &Staging) -> Result<(), Stopped> {
        let prepared = self
            .missing(item, versions)?
            .into_iter()
            .map(|file| {
                let path = staging.new_path();

                staging.prepare(file, &path).map(|()| (file, path))
            })
            .collect::<io::Result<Vec<_>>>()?;

        self.remove(&item.name, versions, |path| {
            named(&item.files, path).is_none()
        })?;

        for (file, prepared) in prepared {
            self.replace(&item.name, file, &prepared, versions)?;
        }

        Ok(())
    }

    fn replace(
        &self,
        name: &str,
        file: &SkillFile,
        prepared: &Path,
        versions: &[Item],
    ) -> Result<(), Stopped> {
        let folder = self.0.join(relative_folder(name));
        let target = folder.join(&file.path);
        let kept = || {
            if known(versions, &file.path) {
                Stopped::Edited(file.path.clone())
            } else {
                Stopped::InTheWay(target.clone())
            }
        };

        match self.find(name, &file.path, versions, Some(file))? {
            Found::Missing => {
                std::fs::create_dir_all(target.parent().unwrap_or(&folder))?;
                move_without_replacing(prepared, &target).map_err(|error| {
                    if error.kind() == io::ErrorKind::AlreadyExists {
                        kept()
                    } else {
                        error.into()
                    }
                })
            }
            Found::Other => Err(Stopped::InTheWay(target)),
            found if found.is(Some(file)) || self.is_ours(name, &file.path, &found, versions) => {
                Ok(std::fs::rename(prepared, &target)?)
            }
            Found::File { .. } => Err(kept()),
        }
    }

    fn remove(
        &self,
        name: &str,
        versions: &[Item],
        leaves: impl Fn(&str) -> bool,
    ) -> Result<(), Stopped> {
        let folder = self.0.join(relative_folder(name));

        for path in paths(versions, &[]).into_iter().filter(|path| leaves(path)) {
            let file = folder.join(path);
            let found = self.find(name, path, versions, None)?;

            if matches!(found, Found::Other) {
                continue;
            }

            if matches!(found, Found::File { .. }) {
                if !self.is_ours(name, path, &found, versions) {
                    return Err(Stopped::Edited(path.to_string()));
                }

                match std::fs::remove_file(&file) {
                    Err(error) if error.kind() != io::ErrorKind::NotFound => {
                        return Err(error.into());
                    }
                    _ => {}
                }
            }

            if !is_instruction_file(name)
                && let Some(parent) = file.parent()
            {
                disk::prune(parent.to_path_buf(), &folder);
            }
        }

        Ok(())
    }
}
