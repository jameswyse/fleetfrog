use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::SystemTime;

use futures_util::StreamExt;
use futures_util::future::join_all;
use futures_util::stream;

use crate::git::fingerprint::fingerprint_repository;
use crate::git::{self, CheckoutLocation};
use crate::paths;
use crate::process::CommandFailed;
use crate::protocol::{Placement, Worktree};
use crate::silent_drives::{
    NOT_ANSWERING, PLACES_ASKED_AT_ONCE, Silent, Steps, answered, ask, ask_in_steps,
};
use crate::store;

const MAXIMUM_DEPTH: usize = 5;
const SKIPPED_DIRECTORIES: [&str; 1] = ["node_modules"];
const GIT_CONCURRENCY: usize = 8;

/// A discovery folder as a path on this machine.
pub fn root_path(root: &str) -> String {
    paths::expand_home(root, &paths::home())
}

#[derive(Default)]
struct Walked {
    repositories: Vec<String>,
    failed: Vec<String>,
    denied: Vec<String>,
}

impl Walked {
    fn read<T>(&mut self, path: &str, result: std::io::Result<T>) -> Option<T> {
        match result {
            Ok(value) => return Some(value),
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                self.denied.push(path.to_owned());
            }
            Err(error) if crate::silent_drives::drive_failed(&error) => {
                self.failed.push(path.to_owned());
            }
            Err(_) => {}
        }
        None
    }
}

/// Directories under `root` that contain a `.git` entry, without descending into repositories or
/// into `skipped`, such as an Archive folder inside a repository folder.
fn find_repository_directories(
    root: &str,
    skipped: Option<&str>,
    candidates: Option<&[String]>,
    steps: &Steps,
) -> Walked {
    let mut walked = Walked::default();
    let mut pending = vec![(root.to_string(), 0)];

    while let Some((directory, depth)) = pending.pop() {
        steps.advance();

        if let Some(candidates) = candidates
            && !candidates
                .iter()
                .any(|path| paths::is_within(path, &directory))
        {
            continue;
        }
        let Some(entries) = walked.read(&directory, std::fs::read_dir(&directory)) else {
            continue;
        };
        let entries: Vec<_> = entries
            .filter_map(|entry| {
                steps.advance();
                walked.read(&directory, entry)
            })
            .collect();

        if entries.iter().any(|entry| entry.file_name() == ".git") {
            walked.repositories.push(directory);
            continue;
        }

        if depth == MAXIMUM_DEPTH {
            continue;
        }

        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            let child = paths::join(&directory, &name);
            let kind = walked.read(&child, entry.file_type());

            steps.advance();

            // Symbolic links are skipped so a link back up the tree cannot loop.
            if kind.is_some_and(|kind| kind.is_dir())
                && !name.starts_with('.')
                && !SKIPPED_DIRECTORIES.contains(&name.as_str())
                && Some(child.as_str()) != skipped
            {
                pending.push((child, depth + 1));
            }
        }
    }

    walked
}

async fn walk(root: &str, skipped: Option<&str>) -> Walked {
    let folder = root.to_string();
    let skipped = skipped.map(String::from);

    ask_in_steps(root, move |steps| {
        find_repository_directories(&folder, skipped.as_deref(), None, steps)
    })
    .await
    .unwrap_or_else(|Silent| Walked {
        repositories: Vec::new(),
        failed: vec![root.to_string()],
        denied: Vec::new(),
    })
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct UnknownCheckout {
    pub directory: String,
    git_changed_at: SystemTime,
}

pub fn by_repository(locations: &[CheckoutLocation]) -> BTreeMap<String, Vec<CheckoutLocation>> {
    let mut repositories: BTreeMap<String, Vec<CheckoutLocation>> = BTreeMap::new();

    for location in locations {
        repositories
            .entry(location.common_directory.clone())
            .or_default()
            .push(location.clone());
    }

    repositories
}

struct KnownRepository {
    exists: bool,
    linked_worktrees: Vec<String>,
}

fn read_known_repository(common_directory: &str) -> KnownRepository {
    KnownRepository {
        exists: Path::new(common_directory).is_dir(),
        linked_worktrees: git::git_directories(common_directory)
            .into_iter()
            .skip(1)
            .filter_map(|directory| git::linked_git_file(Path::new(&directory)).ok())
            .filter_map(|link| link.parent().map(Path::to_path_buf))
            .filter_map(|directory| directory.into_os_string().into_string().ok())
            .collect(),
    }
}

fn read_unknown_checkout(directory: String) -> Option<UnknownCheckout> {
    let directory = std::fs::canonicalize(directory)
        .ok()?
        .into_os_string()
        .into_string()
        .ok()?;
    let git_directory =
        git::git_file_target(&directory).unwrap_or_else(|| Path::new(&directory).join(".git"));
    let git_changed_at = std::fs::metadata(git_directory)
        .and_then(|found| found.modified())
        .ok()?;

    Some(UnknownCheckout {
        directory,
        git_changed_at,
    })
}

pub async fn find_unknown_checkouts(
    folders: &LocalFolders,
    known: &[CheckoutLocation],
) -> Vec<UnknownCheckout> {
    let repositories: Vec<_> = stream::iter(by_repository(known))
        .map(|(common_directory, checkouts)| async move {
            let place = common_directory.clone();
            let read = ask(&place, move || read_known_repository(&common_directory)).await;

            (checkouts, read)
        })
        .buffered(PLACES_ASKED_AT_ONCE)
        .collect()
        .await;
    let mut known_paths = HashSet::new();
    let mut directories = Vec::new();

    for root in &folders.roots {
        directories.extend(walk(root, folders.archive.as_deref()).await.repositories);
    }

    for (checkouts, read) in repositories {
        let linked_worktrees = match read {
            Ok(repository) if !repository.exists => continue,
            Ok(repository) => repository.linked_worktrees,
            Err(Silent) => Vec::new(),
        };

        if checkouts
            .iter()
            .any(|known| known.placement == Placement::Repositories)
        {
            directories.extend(linked_worktrees);
        }

        known_paths.extend(checkouts.into_iter().map(|known| known.path));
    }

    directories.retain(|directory| !known_paths.contains(directory));

    stream::iter(directories)
        .map(|directory| async move {
            let place = directory.clone();

            ask(&place, move || read_unknown_checkout(directory))
                .await
                .ok()
                .flatten()
        })
        .buffered(PLACES_ASKED_AT_ONCE)
        .filter_map(std::future::ready)
        .filter(|checkout| std::future::ready(!known_paths.contains(&checkout.directory)))
        .collect()
        .await
}

/// Linked worktrees of the repository at `directory`, wherever they live.
async fn linked_worktree_paths(directory: &str) -> Result<Vec<String>, Silent> {
    let records = match git::list_worktrees(directory).await {
        Ok(records) => records,
        Err(error) if error.unavailable => return Err(Silent),
        Err(_) => return ask_checkout(directory).await.map(|_| Vec::new()),
    };

    // Bare and prunable entries have no usable working tree.
    Ok(records
        .into_iter()
        .filter(|record| !record.bare && !record.prunable)
        .map(|record| record.path)
        .collect())
}

async fn locate(candidate: String) -> Result<Option<CheckoutLocation>, Silent> {
    match git::discover_checkout(&candidate).await? {
        Some(location) => Ok(Some(location)),
        None => {
            ask_checkout(&candidate).await?;
            git::locate_damaged_checkout(&candidate).await
        }
    }
}

/// The Archive folder as a path on this machine, or None when none is set or it can't be one here
/// because it holds a repository folder.
fn archive_path(archive_folder: Option<&str>, roots: &[String]) -> Option<String> {
    match paths::check_archive_folder(archive_folder?, &paths::home(), roots) {
        paths::ArchiveFolderCheck::Valid(path) => Some(path),
        _ => None,
    }
}

/// This machine's repository folders and Archive folder with symbolic links resolved, so they
/// compare with the paths Git reports.
pub struct LocalFolders {
    pub roots: Vec<String>,
    pub archive: Option<String>,
}

impl LocalFolders {
    pub async fn resolve(roots: &[String], archive_folder: Option<&str>) -> LocalFolders {
        let resolved = async |path: String| {
            let unresolved = paths::resolve("/", &path);

            match ask(&unresolved, move || paths::resolve_existing(&path)).await {
                Ok(Ok(resolved)) => resolved,
                Ok(Err(_)) | Err(Silent) => unresolved,
            }
        };
        let archive = match archive_path(archive_folder, roots) {
            Some(archive) => Some(resolved(archive).await),
            None => None,
        };
        let roots = join_all(roots.iter().map(|root| resolved(root_path(root)))).await;

        LocalFolders {
            archive: archive
                .filter(|archive| !roots.iter().any(|root| paths::is_within(root, archive))),
            roots,
        }
    }
}

/// The location with its placement: archived when it's inside the Archive folder.
async fn place_location(
    mut location: CheckoutLocation,
    archive: Option<&str>,
) -> Result<CheckoutLocation, Silent> {
    if !archive.is_some_and(|archive| paths::is_within(&location.path, archive)) {
        location.placement = Placement::Repositories;

        return Ok(location);
    }

    ask(&location.common_directory.clone(), move || {
        location.placement = store::archived_placement(&location);
        location
    })
    .await
}

pub struct Discovery {
    pub locations: Vec<CheckoutLocation>,
    pub silent: Vec<String>,
    pub denied: Vec<String>,
}

pub fn name_main_checkouts(locations: &mut [CheckoutLocation]) {
    let mains: HashMap<_, _> = locations
        .iter()
        .filter(|location| location.worktree == Worktree::Main)
        .map(|location| (location.common_directory.clone(), location.path.clone()))
        .collect();

    for location in locations {
        if let Worktree::Linked { main_path } = &mut location.worktree
            && let Some(known) = mains.get(&location.common_directory)
        {
            main_path.clone_from(known);
        }
    }
}

pub async fn locate_all(
    candidates: impl IntoIterator<Item = String>,
    archive: Option<&str>,
) -> Discovery {
    let mut seen = HashSet::new();
    let candidates: Vec<String> = candidates
        .into_iter()
        .filter(|candidate| seen.insert(candidate.clone()))
        .collect();
    let located: Vec<Result<Option<CheckoutLocation>, String>> = stream::iter(candidates)
        .map(|candidate| async move { locate(candidate.clone()).await.map_err(|Silent| candidate) })
        .buffered(GIT_CONCURRENCY)
        .collect()
        .await;
    let mut locations: Vec<CheckoutLocation> = Vec::new();
    let mut silent = Vec::new();

    for located in located {
        let location = match located {
            Ok(Some(location)) => location,
            Ok(None) => continue,
            Err(candidate) => {
                silent.push(candidate);
                continue;
            }
        };
        let common_directory = location.common_directory.clone();
        let location = match place_location(location, archive).await {
            Ok(location) => location,
            Err(Silent) => {
                silent.push(common_directory);
                continue;
            }
        };
        match locations
            .iter_mut()
            .find(|known| known.path == location.path)
        {
            Some(known) => *known = location,
            None => locations.push(location),
        }
    }

    name_main_checkouts(&mut locations);

    Discovery {
        locations,
        silent,
        denied: Vec::new(),
    }
}

/// The main checkout at `main` and its linked worktrees, wherever they live, as a discovery walk
/// would find them.
pub async fn repository_checkouts(
    main: &str,
    archive: Option<&str>,
) -> Result<Vec<CheckoutLocation>, String> {
    let worktrees = linked_worktree_paths(main)
        .await
        .map_err(|Silent| NOT_ANSWERING)?;
    let found = locate_all(std::iter::once(main.to_string()).chain(worktrees), archive).await;

    if found.silent.is_empty() {
        Ok(found.locations)
    } else {
        Err(NOT_ANSWERING.into())
    }
}

pub async fn ask_checkout(directory: &str) -> Result<bool, Silent> {
    let checkout = directory.to_string();
    let dot_git = paths::join(directory, ".git");

    ask_in_steps(&dot_git.clone(), move |steps| {
        answered(std::fs::read_to_string(&dot_git))?;

        let git_directory = git::git_file_target(&checkout)
            .and_then(|target| target.into_os_string().into_string().ok());
        answered(fingerprint_repository(
            git_directory.as_deref().unwrap_or(&dot_git),
            steps,
        ))?;

        let git = Path::new(&dot_git);
        Ok(!git.symlink_metadata().is_ok_and(|entry| entry.is_dir())
            || git.join("commondir").try_exists().unwrap_or(true)
            || git.join("worktrees").try_exists().unwrap_or(true))
    })
    .await?
}

pub async fn discover_checkouts(roots: &[String], archive_folder: Option<&str>) -> Discovery {
    let LocalFolders { roots, archive } = LocalFolders::resolve(roots, archive_folder).await;
    let archive = archive.as_deref();
    let folders = roots
        .iter()
        .map(|root| (root.as_str(), archive))
        .chain(archive.map(|archive| (archive, None)));
    let mut directories = Vec::new();
    let mut silent = Vec::new();

    let mut denied = Vec::new();
    for (folder, skipped) in folders {
        let walked = walk(folder, skipped).await;

        directories.extend(walked.repositories);
        silent.extend(walked.failed);
        for path in walked.denied {
            if path == folder {
                silent.push(path);
            } else {
                denied.push(path);
            }
        }
    }

    let answered: Vec<Result<Vec<String>, String>> = stream::iter(directories.clone())
        .map(|directory| async move {
            let worktrees = async {
                let may_have_worktrees = ask_checkout(&directory).await?;
                if may_have_worktrees {
                    linked_worktree_paths(&directory).await
                } else {
                    Ok(Vec::new())
                }
            }
            .await;

            worktrees.map_err(|Silent| directory)
        })
        .buffered(GIT_CONCURRENCY)
        .collect()
        .await;

    for repository in answered {
        match repository {
            Ok(worktrees) => directories.extend(worktrees),
            Err(directory) => {
                directories.retain(|known| *known != directory);
                silent.push(directory);
            }
        }
    }

    let mut discovery = locate_all(directories, archive).await;

    discovery.silent.extend(silent);
    discovery.denied = denied;
    discovery
}

fn surviving_path(root: &Path, removed: impl Fn(&Path) -> bool) -> Option<std::path::PathBuf> {
    let resolved = std::fs::canonicalize(root).ok()?;
    let mut pending = vec![root.to_owned()];
    let mut seen = HashSet::new();
    while let Some(path) = pending.pop() {
        for prefix in path.ancestors() {
            if !seen.insert(prefix.to_owned()) {
                continue;
            }
            if removed(&std::fs::canonicalize(prefix).ok()?) {
                return None;
            }
            if let Ok(target) = std::fs::read_link(prefix) {
                let parent = std::fs::canonicalize(prefix.parent()?).ok()?;
                if removed(&parent.join(prefix.file_name()?)) {
                    return None;
                }
                pending.push(parent.join(target));
            }
        }
    }
    Some(resolved)
}

pub fn git_metadata_survives(checkout: &str, removing: &Path) -> bool {
    let root = Path::new(checkout);
    let dot_git = root.join(".git");
    let removed = |path: &Path| {
        let kept_by_stash = root == removing && (path == root || path.starts_with(&dot_git));
        path.starts_with(removing) && !kept_by_stash
    };
    let Some(entry) = surviving_path(&dot_git, removed) else {
        return false;
    };
    let admin = if entry.is_dir() {
        entry
    } else {
        let Some(admin) =
            git::git_file_target(checkout).and_then(|target| surviving_path(&target, removed))
        else {
            return false;
        };
        admin
    };
    let pointer = admin.join("commondir");
    match std::fs::read_to_string(&pointer) {
        Ok(common) => {
            surviving_path(&pointer, removed).is_some()
                && surviving_path(&admin.join(common.trim_end()), removed).is_some()
        }
        Err(error) => error.kind() == std::io::ErrorKind::NotFound && !pointer.is_symlink(),
    }
}

pub async fn recovery_checkout(
    repository: &CheckoutLocation,
    removing: &str,
    roots: &[String],
    archive_folder: Option<&str>,
) -> Result<CheckoutLocation, crate::process::GitError> {
    let archive = archive_path(archive_folder, roots);
    let mut roots: Vec<_> = roots.iter().map(|root| root_path(root)).collect();
    roots.extend(archive);
    let common_directory = &repository.common_directory;
    let mut candidates = linked_worktree_paths(common_directory)
        .await
        .unwrap_or_default();
    candidates.push(repository.path.clone());
    candidates.retain(|path| !paths::is_within(path, removing));
    let (removing, metadata_survives) = {
        let removing = removing.to_string();
        let shared = common_directory.clone();

        ask(common_directory, move || {
            let removing = std::fs::canonicalize(&removing).unwrap_or_else(|_| removing.into());
            let survives =
                surviving_path(Path::new(&shared), |path| path.starts_with(&removing)).is_some();

            (removing, survives)
        })
        .await
        .map_err(CommandFailed::from)?
    };

    if !metadata_survives {
        return Err(crate::process::GitError::Failed("The shared Git directory would be lost. Move it outside the worktree before removing it.".into()));
    }

    for root in roots {
        let removing = removing.clone();
        let candidates = candidates.clone();
        let directories = ask_in_steps(&root.clone(), move |steps| {
            let root = surviving_path(Path::new(&root), |path| path.starts_with(&removing))?
                .into_os_string()
                .into_string()
                .ok()?;
            let mut found =
                find_repository_directories(&root, None, Some(&candidates), steps).repositories;

            found.retain(|directory| {
                candidates.contains(directory) && git_metadata_survives(directory, &removing)
            });
            Some(found)
        })
        .await
        .ok()
        .flatten()
        .unwrap_or_default();

        for directory in directories {
            if let Some(location) = git::locate_checkout(&directory).await
                && &location.common_directory == common_directory
            {
                return Ok(location);
            }
        }
    }

    Err(crate::process::GitError::Failed("Removing this worktree would leave no checkout where FleetFrog can restore branches or stashes. Add another checkout of this clone to a scanned folder first.".into()))
}
