use std::collections::BTreeSet;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use rustix::fs::{CWD, RenameFlags, renameat_with};

use super::disk::{self, Folder, Found};
use super::record::Record;
use super::{Item, SkillFile, State, is_instruction_file};

pub const SKILLS: &str = ".agents/skills";
const STAGING: &str = ".agents/.fleetfrog";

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

pub struct Home<'a>(pub &'a Path);

pub struct Staging(PathBuf);

impl Staging {
    pub fn open(home: &Home) -> Result<Self, String> {
        let path = home.0.join(STAGING);

        match disk::folder(home.0, Path::new(STAGING)).map_err(|error| failure(&error))? {
            Folder::Blocked(blocked) => {
                return Err(format!(
                    "{} is a link or a file. Replace it with a folder.",
                    home.shorten(&blocked)
                ));
            }
            Folder::Real => std::fs::remove_dir_all(&path).map_err(|error| failure(&error))?,
            Folder::Missing => {}
        }

        std::fs::create_dir_all(&path).map_err(|error| failure(&error))?;

        Ok(Self(path))
    }

    pub fn keep(&self, checksum: &str, contents: &[u8]) -> io::Result<()> {
        std::fs::write(self.0.join(checksum), contents)
    }

    fn prepare(&self, file: &SkillFile, to: &Path) -> io::Result<()> {
        let mut staged = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(if file.executable { 0o777 } else { 0o666 })
            .open(to)?;

        io::copy(
            &mut std::fs::File::open(self.0.join(&file.checksum))?,
            &mut staged,
        )?;
        staged.flush()?;
        staged.sync_all()
    }

    fn new_path(&self) -> PathBuf {
        self.0.join(crate::random_suffix())
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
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

        disk::find(&self.0.join(relative_folder(name)), path, &sizes)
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

            let ours = versions.iter().any(|version| {
                found.is(named(&version.files, path))
                    || found.is(named_in_any_case(&version.files, path))
            }) || want.is_some()
                && matches!(found, Found::Other)
                && swaps_with_folder(versions, path);

            if !ours {
                let known = versions
                    .iter()
                    .any(|version| named(&version.files, path).is_some());

                if known { &mut edited } else { &mut blocking }.push(path.to_string());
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
            return Ok(in_the_way(&if is_instruction_file(name) {
                folder.join(name)
            } else {
                folder
            }));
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
            Plan::Install => Ok(item.files.iter().collect()),
            Plan::Update => self.missing(item, versions),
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
        let plan = self
            .plan(name, wanted, record.versions(name))
            .map_err(|error| failure(&error))?;

        let settled = match (plan, wanted) {
            (Plan::Keep(state), _) => return Ok(state),
            (Plan::Record, Some(item)) => record.finish(item),
            (Plan::Install, Some(item)) => {
                let staging = staging.as_ref().map_err(Clone::clone)?;

                record
                    .start(item)
                    .and_then(|()| self.install(item, staging))
                    .and_then(|()| record.finish(item))
            }
            (Plan::Update, Some(item)) => {
                let staging = staging.as_ref().map_err(Clone::clone)?;
                let versions = record.versions(name).to_vec();

                record
                    .start(item)
                    .and_then(|()| self.update(item, &versions, staging))
                    .and_then(|()| record.finish(item))
            }
            (Plan::Remove, _) => self
                .remove(name, record.versions(name), |_| true)
                .and_then(|()| record.forget(name)),
            (Plan::Forget, _) => record.forget(name),
            (Plan::Record | Plan::Install | Plan::Update, None) => Ok(()),
        };

        settled
            .map(|()| State::Installed)
            .map_err(|error| failure(&error))
    }

    fn install(&self, item: &Item, staging: &Staging) -> io::Result<()> {
        let target = self.0.join(relative_folder(&item.name));

        if is_instruction_file(&item.name) {
            return self.put(&item.files, &target, staging);
        }

        let prepared = staging.new_path();

        for file in &item.files {
            let path = prepared.join(&file.path);

            std::fs::create_dir_all(path.parent().unwrap_or(&prepared))?;
            staging.prepare(file, &path)?;
        }

        std::fs::create_dir_all(self.0.join(SKILLS))?;
        move_without_replacing(&prepared, &target)
    }

    fn update(&self, item: &Item, versions: &[Item], staging: &Staging) -> io::Result<()> {
        let missing: Vec<SkillFile> = self.missing(item, versions)?.into_iter().cloned().collect();

        self.remove(&item.name, versions, |path| {
            named(&item.files, path).is_none()
        })?;
        self.put(&missing, &self.0.join(relative_folder(&item.name)), staging)
    }

    fn put(&self, files: &[SkillFile], folder: &Path, staging: &Staging) -> io::Result<()> {
        for file in files {
            let target = folder.join(&file.path);
            let prepared = staging.new_path();

            std::fs::create_dir_all(target.parent().unwrap_or(folder))?;
            staging.prepare(file, &prepared)?;

            if std::fs::symlink_metadata(&target).is_ok() {
                std::fs::rename(&prepared, &target)?;
            } else {
                move_without_replacing(&prepared, &target)?;
            }
        }

        Ok(())
    }

    fn remove(
        &self,
        name: &str,
        versions: &[Item],
        leaves: impl Fn(&str) -> bool,
    ) -> io::Result<()> {
        let folder = self.0.join(relative_folder(name));

        for path in paths(versions, &[]).into_iter().filter(|path| leaves(path)) {
            let file = folder.join(path);

            match std::fs::remove_file(&file) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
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
