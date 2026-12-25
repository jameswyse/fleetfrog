use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::time::SystemTime;

use futures_util::StreamExt;
use futures_util::stream;

use crate::git::{self, CheckoutLocation};
use crate::paths;
use crate::protocol::{Placement, Worktree};
use crate::store;

const MAXIMUM_DEPTH: usize = 5;
const SKIPPED_DIRECTORIES: [&str; 1] = ["node_modules"];
const GIT_CONCURRENCY: usize = 8;

/// A discovery folder as a path on this machine.
pub fn root_path(root: &str) -> String {
    paths::expand_home(root, &paths::home())
}

/// Directories under `root` that contain a `.git` entry, without descending into repositories or
/// into `skipped`, such as an Archive folder inside a repository folder.
fn find_repository_directories(
    root: &str,
    skipped: Option<&str>,
    candidates: Option<&[String]>,
) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![(root.to_string(), 0)];

    while let Some((directory, depth)) = pending.pop() {
        if let Some(candidates) = candidates
            && !candidates
                .iter()
                .any(|path| paths::is_within(path, &directory))
        {
            continue;
        }
        // Missing roots and unreadable directories contribute nothing.
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        let entries: Vec<_> = entries.flatten().collect();

        if entries.iter().any(|entry| entry.file_name() == ".git") {
            found.push(directory);
            continue;
        }

        if depth == MAXIMUM_DEPTH {
            continue;
        }

        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            let child = paths::join(&directory, &name);
            // Symbolic links are skipped so a link back up the tree cannot loop.
            let is_directory = entry.file_type().is_ok_and(|kind| kind.is_dir());

            if is_directory
                && !name.starts_with('.')
                && !SKIPPED_DIRECTORIES.contains(&name.as_str())
                && Some(child.as_str()) != skipped
            {
                pending.push((child, depth + 1));
            }
        }
    }

    found
}

async fn find_in_background(root: String, skipped: Option<String>) -> Vec<String> {
    tokio::task::spawn_blocking(move || {
        find_repository_directories(&root, skipped.as_deref(), None)
    })
    .await
    .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct UnknownCheckout {
    pub directory: String,
    git_changed_at: SystemTime,
}

pub fn find_unknown_checkouts(
    folders: &LocalFolders,
    known: &[CheckoutLocation],
) -> Vec<UnknownCheckout> {
    let known_paths: HashSet<&str> = known
        .iter()
        .filter(|known| Path::new(&known.common_directory).is_dir())
        .map(|known| known.path.as_str())
        .collect();
    let repositories: BTreeSet<&str> = known
        .iter()
        .filter(|known| known.placement == Placement::Repositories)
        .map(|known| known.common_directory.as_str())
        .collect();
    let linked = repositories.into_iter().flat_map(|common_directory| {
        git::git_directories(common_directory)
            .into_iter()
            .skip(1)
            .filter_map(|directory| git::linked_git_file(Path::new(&directory)).ok())
            .filter_map(|link| std::fs::canonicalize(link.parent()?).ok())
            .filter_map(|directory| directory.into_os_string().into_string().ok())
    });

    folders
        .roots
        .iter()
        .flat_map(|root| find_repository_directories(root, folders.archive.as_deref(), None))
        .chain(linked)
        .filter(|directory| !known_paths.contains(directory.as_str()))
        .filter_map(|directory| {
            let git_directory = git::git_file_target(&directory)
                .unwrap_or_else(|| Path::new(&directory).join(".git"));
            let git_changed_at = std::fs::metadata(git_directory)
                .and_then(|found| found.modified())
                .ok()?;

            Some(UnknownCheckout {
                directory,
                git_changed_at,
            })
        })
        .collect()
}

/// Linked worktrees of the repository at `directory`, wherever they live.
async fn linked_worktree_paths(directory: &str) -> Vec<String> {
    // Bare and prunable entries have no usable working tree.
    git::list_worktrees(directory)
        .await
        .map(|records| {
            records
                .into_iter()
                .filter(|record| !record.bare && !record.prunable)
                .map(|record| record.path)
                .collect()
        })
        .unwrap_or_default()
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
    pub fn resolve(roots: &[String], archive_folder: Option<&str>) -> LocalFolders {
        let resolved =
            |path: String| paths::resolve_existing(&path).unwrap_or(paths::resolve("/", &path));
        let archive = archive_path(archive_folder, roots).map(resolved);
        let roots: Vec<String> = roots.iter().map(|root| resolved(root_path(root))).collect();

        LocalFolders {
            archive: archive
                .filter(|archive| !roots.iter().any(|root| paths::is_within(root, archive))),
            roots,
        }
    }
}

/// The location with its placement: archived when it's inside the Archive folder.
fn place_location(
    mut location: CheckoutLocation,
    archive: Option<&str>,
) -> Result<CheckoutLocation, String> {
    if archive.is_some_and(|archive| paths::is_within(&location.path, archive)) {
        location.placement = store::archived_placement(&location)?;
    } else {
        location.placement = Placement::Repositories;
    }

    Ok(location)
}

pub struct Discovery {
    pub locations: Vec<CheckoutLocation>,
    pub complete: Result<(), String>,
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

async fn locate_all(
    candidates: impl IntoIterator<Item = String>,
    archive: Option<&str>,
) -> Discovery {
    let mut seen = HashSet::new();
    let candidates: Vec<String> = candidates
        .into_iter()
        .filter(|candidate| seen.insert(candidate.clone()))
        .collect();
    let located: Vec<Option<CheckoutLocation>> = stream::iter(candidates)
        .map(|candidate| async move { git::locate_checkout(&candidate).await })
        .buffered(GIT_CONCURRENCY)
        .collect()
        .await;
    let mut locations: Vec<CheckoutLocation> = Vec::new();
    let mut complete = Ok(());

    for location in located.into_iter().flatten() {
        let location = match place_location(location, archive) {
            Ok(location) => location,
            Err(error) => {
                complete = Err(error);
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
        complete,
    }
}

/// The main checkout at `main` and its linked worktrees, wherever they live, as a discovery walk
/// would find them.
pub async fn repository_checkouts(
    main: &str,
    archive: Option<&str>,
) -> Result<Vec<CheckoutLocation>, String> {
    let worktrees = linked_worktree_paths(main).await;

    let found = locate_all(std::iter::once(main.to_string()).chain(worktrees), archive).await;
    found.complete?;
    Ok(found.locations)
}

pub async fn discover_checkouts(roots: &[String], archive_folder: Option<&str>) -> Discovery {
    let LocalFolders { roots, archive } = LocalFolders::resolve(roots, archive_folder);
    let mut directories = Vec::new();

    for root in roots {
        directories.extend(find_in_background(root, archive.clone()).await);
    }

    let archived = match &archive {
        None => Vec::new(),
        Some(archive) => find_in_background(archive.clone(), None).await,
    };
    let directories: Vec<String> = directories.into_iter().chain(archived).collect();
    let worktrees: Vec<Vec<String>> = stream::iter(directories.clone())
        .map(|directory| async move { linked_worktree_paths(&directory).await })
        .buffered(GIT_CONCURRENCY)
        .collect()
        .await;

    locate_all(
        directories
            .into_iter()
            .chain(worktrees.into_iter().flatten()),
        archive.as_deref(),
    )
    .await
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
    let mut candidates = linked_worktree_paths(common_directory).await;
    candidates.push(repository.path.clone());
    candidates.retain(|path| !paths::is_within(path, removing));
    let removing = std::fs::canonicalize(removing).unwrap_or_else(|_| removing.into());
    if surviving_path(Path::new(common_directory), |path| {
        path.starts_with(&removing)
    })
    .is_none()
    {
        return Err(crate::process::GitError::Failed("The shared Git directory would be lost. Move it outside the worktree before removing it.".into()));
    }
    let directories = tokio::task::spawn_blocking(move || {
        roots
            .into_iter()
            .filter_map(|root| surviving_path(Path::new(&root), |path| path.starts_with(&removing)))
            .filter_map(|root| root.into_os_string().into_string().ok())
            .flat_map(|root| find_repository_directories(&root, None, Some(&candidates)))
            .filter(|directory| {
                candidates.contains(directory) && git_metadata_survives(directory, &removing)
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    for directory in directories {
        if let Some(location) = git::locate_checkout(&directory).await
            && &location.common_directory == common_directory
        {
            return Ok(location);
        }
    }
    Err(crate::process::GitError::Failed("Removing this worktree would leave no checkout where FleetFrog can restore branches or stashes. Add another checkout of this clone to a scanned folder first.".into()))
}
