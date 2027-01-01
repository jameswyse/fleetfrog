//! The checkout trash, and deleting checkouts for good.

use aws_lc_rs::rand::SecureRandom;
use std::os::unix::fs::MetadataExt;

use crate::checkout_disks::{ClosedFolders, Mounts};
use crate::git::{self, CheckoutLocation};
use crate::inspect::{
    Fetch, cache_deletion_fingerprint, checkout_contents, inspect_checkout, unsaved_files_digest,
};
use crate::paths;
use crate::process::{GitAction, GitError, disk_usage, run_git_action};
use crate::protocol::{
    ActionOutcome, ActionResult, Head, LinkedWorktree, SkipReason, TrashedCheckout,
    TrashedWorktree, WorktreeState, failed, skipped, succeeded,
};
use crate::silent_drives::{NOT_ANSWERING, ask};
use crate::store;
use crate::time::Utc;

use super::Context;
use super::moves::{WhenTaken, movable_problem, perform_checkout_move, plan_checkout_move};

/// A random version 4 UUID, as `crypto.randomUUID` makes.
pub fn random_uuid() -> String {
    let mut bytes = [0u8; 16];

    aws_lc_rs::rand::SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system has randomness");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    let hex: String = crate::hex(&bytes).collect();

    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// What a folder takes up on disk.
async fn size_of(folder: &str) -> u64 {
    disk_usage(&paths::dirname(folder), &[paths::basename(folder)])
        .await
        .first()
        .copied()
        .unwrap_or(0)
}

/// Deletes cache folders inside `folder`, returning the bytes they took up and any that couldn't
/// be deleted. A symbolic link is removed itself, never what it points at.
async fn remove_caches(
    folder: &str,
    caches: &[String],
    approved_sizes: Option<&[u64]>,
) -> (u64, Vec<String>) {
    let inside: Vec<String> = caches
        .iter()
        .filter(|entry| paths::is_within(&paths::resolve(folder, entry), folder))
        .cloned()
        .collect();
    let sizes = disk_usage(folder, &inside).await;
    if approved_sizes.is_some_and(|approved| approved != sizes || inside != caches) {
        return (
            0,
            vec!["The cache folders changed after approval.".to_owned()],
        );
    }
    let mounts = match Mounts::under(folder, ClosedFolders::Skipped).await {
        Ok(mounts) => mounts,
        Err(problem) => return (0, vec![problem]),
    };
    let device = |path: &str| {
        std::fs::symlink_metadata(path)
            .ok()
            .map(|found| found.dev())
    };
    let folder_device = device(folder);
    let mut freed = 0;
    let mut problems = Vec::new();

    for (index, entry) in inside.iter().enumerate() {
        let path = paths::resolve(folder, entry);
        if (cfg!(target_os = "macos") && device(&path) != folder_device)
            || mounts
                .iter()
                .any(|mount| mount != folder && paths::is_within(&path, mount))
        {
            problems.push(format!("{entry} is on a drive mounted inside this folder"));
            continue;
        }
        if std::fs::symlink_metadata(&path).is_ok_and(|file| file.is_dir()) {
            match crate::inspect::repository_paths(&path).await {
                Ok(roots) if roots.is_empty() => {}
                Ok(_) => {
                    problems.push(format!("{entry} contains a repository"));
                    continue;
                }
                Err(error) => {
                    problems.push(error.message);
                    continue;
                }
            }
        }
        match store::remove_tree(path).await {
            Ok(()) => freed += sizes.get(index).copied().unwrap_or(0),
            Err(error) => problems.push(format!("{entry}: Error: {error}")),
        }
    }

    (freed, problems)
}

fn trashed_worktrees(moved: &[crate::protocol::MovedFolder]) -> Vec<TrashedWorktree> {
    moved
        .iter()
        .map(|moved| TrashedWorktree {
            original_path: moved.from.clone(),
            trashed_path: moved.to.clone(),
        })
        .collect()
}

pub async fn trash_checkout(
    location: &CheckoutLocation,
    fingerprint: &str,
    remove_cache_folders: bool,
    trash: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    if let Some(problem) = movable_problem(location) {
        return Ok(problem);
    }

    let size_bytes = size_of(&location.path).await;
    let status = git::read_git_status(location).await?;
    let contents = checkout_contents(location, &status.worktrees).await?;
    let approved_sizes = if remove_cache_folders && fingerprint.starts_with("caches:") {
        let sizes = disk_usage(&location.path, &contents.ignored.caches).await;
        if fingerprint != cache_deletion_fingerprint(&contents.fingerprint, &sizes) {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        Some(sizes)
    } else {
        if !fingerprint.starts_with(&contents.fingerprint) {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        None
    };

    let id = random_uuid();
    let index = trash;
    let disk = store::trash_for(index, &location.path, &id)
        .map_err(|e| GitError::Failed(e.to_string()))?;
    let trash = disk.as_str();
    let mut count = 0;
    let planned = match plan_checkout_move(
        &location.path,
        &location.common_directory,
        &store::item_checkout_path(trash, &id),
        |worktree| {
            count += 1;
            Some(store::item_worktree_path(
                trash,
                &id,
                &format!("{count}-{}", paths::basename(worktree)),
            ))
        },
        WhenTaken::Refuse,
    )
    .await?
    {
        Ok(planned) => planned,
        Err(refused) => return Ok(refused),
    };
    let item = TrashedCheckout {
        id: id.clone(),
        original_path: location.path.clone(),
        identity: location.identity.clone(),
        directory_name: location.directory_name.clone(),
        branch: match status.head {
            Head::Detached { .. } => None,
            head => head.name().map(String::from),
        },
        last_commit: status.last_commit,
        trashed_at: Utc::now(),
        size_bytes,
        worktrees: trashed_worktrees(&planned.separate),
    };

    if let Err(message) = store::write_indexed_trash(index, trash, &item, None) {
        return Ok(failed(message.to_string()));
    }

    match perform_checkout_move(&planned, context).await {
        Ok(moved) => {
            if let Some(problem) = moved.problem {
                return Ok(problem);
            }
        }
        Err(outcome) => {
            store::forget_trash_item(trash, &id);
            store::forget_disk(index, &id);
            return Ok(outcome);
        }
    }
    let trashed = &planned.main.to;
    let caches = &contents.ignored.caches;
    let (freed_bytes, problems) = if remove_cache_folders && !caches.is_empty() {
        remove_caches(trashed, caches, approved_sizes.as_deref()).await
    } else {
        (0, Vec::new())
    };

    for line in problems {
        context
            .output
            .write(&format!("Couldn't delete a cache folder, {line}\n"));
    }

    // The record is already saved, so a failure here only leaves it out of date.
    let updated = TrashedCheckout {
        size_bytes: size_of(trashed).await,
        ..item
    };
    if store::write_trash_item(trash, &updated).is_ok() && trash != index {
        let _ = store::update_index(index, trash, &updated);
    }

    Ok(succeeded(ActionResult::Trashed { freed_bytes }))
}

pub async fn delete_checkout(
    location: &CheckoutLocation,
    fingerprint: &str,
    discard_unique_work: bool,
    fetch: Fetch,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    if let Some(problem) = movable_problem(location) {
        return Ok(problem);
    }

    Mounts::refuse_under(&location.path)
        .await
        .map_err(GitError::Failed)?;

    let inspection = inspect_checkout(location, fetch, context.cancel).await?;
    if context.cleanup.is_some() {
        super::cleanup::check_clone(&inspection)?;
    }
    let worktrees = git::read_linked_worktrees(&location.path, &location.common_directory).await?;
    let contents = checkout_contents(location, &worktrees).await?;

    if let Some(message) = contents.deletion_problem {
        return Ok(failed(message));
    }

    let unsaved = unsaved_files_digest(&location.path).await?;
    let changed_since = !fingerprint.starts_with(&format!("{}.{unsaved}.", contents.fingerprint));

    if inspection.fingerprint != fingerprint || changed_since {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }
    if context.cleanup.is_none() && !discard_unique_work && !inspection.nothing_unique() {
        return Ok(skipped(SkipReason::UniqueWork));
    }

    let count = git::count_linked_worktrees(&worktrees, WorktreeState::Present);
    if !discard_unique_work && count > 0 {
        return Ok(skipped(SkipReason::HasWorktrees { count }));
    }
    if git::read_linked_worktrees(&location.path, &location.common_directory).await? != worktrees {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }

    if let Some(message) =
        git::registration_problem(&location.common_directory, worktrees.len()).await?
    {
        return Ok(failed(message));
    }
    for worktree in worktrees
        .iter()
        .filter(|tree| tree.state == WorktreeState::Present)
    {
        if count > 1
            && let Some(nested) = crate::inspect::nested_repository(&worktree.path).await?
        {
            return Ok(failed(crate::inspect::nested_repository_problem(&nested)));
        }
        if !git::links_back(&worktree.path, &location.common_directory) {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        Mounts::refuse_under(&worktree.path)
            .await
            .map_err(GitError::Failed)?;

        run_git_action(
            GitAction::new(
                &location.path,
                &["worktree", "remove", "--force", "--force", &worktree.path],
                context.output,
            ),
            context.cancel,
        )
        .await?;
    }

    if count > 0
        && let Some(nested) = crate::inspect::nested_repository(&location.path).await?
    {
        return Ok(failed(crate::inspect::nested_repository_problem(&nested)));
    }
    if let Some(target) = context.cleanup {
        target
            .before_removal(&location.path, &location.common_directory)
            .await?;
    }
    if let Err(error) = store::remove_tree(location.path.clone()).await {
        return Ok(failed(format!(
            "Couldn't delete {}: Error: {error}",
            location.path
        )));
    }

    context
        .output
        .write(&format!("Deleted {}\n", location.path));

    Ok(succeeded(ActionResult::Deleted))
}

fn worktree_problem(
    item: &TrashedCheckout,
    worktrees: &[LinkedWorktree],
    restoring: bool,
) -> Option<ActionOutcome> {
    for tree in &item.worktrees {
        let registered = worktrees
            .iter()
            .find(|entry| entry.path == tree.trashed_path);
        if registered.is_some_and(|entry| entry.state == WorktreeState::Present) {
            continue;
        }
        if std::fs::symlink_metadata(&tree.trashed_path)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        {
            let original = worktrees
                .iter()
                .find(|entry| entry.path == tree.original_path);
            if registered.is_none()
                && original.is_none_or(|entry| restoring && entry.state == WorktreeState::Present)
            {
                continue;
            }
            return Some(failed(format!(
                "The worktree from {} isn't in the trash. Make sure its drive is connected and restore the checkout before emptying the trash.",
                tree.original_path
            )));
        }
        return Some(failed(format!(
            "FleetFrog couldn't verify the worktree at {}. Check its Git link before restoring or emptying the trash.",
            tree.trashed_path
        )));
    }
    None
}

struct CheckoutInTrash {
    root: String,
    checkout: String,
    item: TrashedCheckout,
    /// None when its deletion began and stopped partway, so there's nothing left to protect.
    worktrees: Option<Vec<LinkedWorktree>>,
}

async fn checkout_in_trash(trash: &str, id: &str) -> Result<Option<CheckoutInTrash>, GitError> {
    let (index, item_id) = (trash.to_owned(), id.to_owned());
    let (disk, root, item, deleting) = ask(&store::item_directory(trash, id), move || {
        let disk = store::trash_disk(&index, &item_id).map_err(|e| e.to_string())?;
        let root = paths::resolve_existing(&disk)
            .map_err(|error| format!("Check the trash folder at {disk}. {error}"))?;
        let item = store::read_trash_item(&root, &item_id);
        let deleting = store::deletion_began(&root, &item_id)
            || store::only_trash_metadata_remains(&root, &item_id);
        Ok::<_, String>((disk, root, item, deleting))
    })
    .await
    .map_err(|_| GitError::Failed(NOT_ANSWERING.into()))?
    .map_err(GitError::Failed)?;
    let trash = disk.as_str();
    let Some(mut item) = item else {
        return Ok(None);
    };
    let checkout = store::item_checkout_path(&root, id);
    let mut worktrees = if deleting {
        None
    } else {
        Some(git::read_linked_worktrees(&checkout, &paths::join(&checkout, ".git")).await?)
    };
    if root != trash {
        let alias = format!("{}/", store::item_directory(trash, id));
        let directory = store::item_directory(&root, id);
        for path in item
            .worktrees
            .iter_mut()
            .map(|tree| &mut tree.trashed_path)
            .chain(worktrees.iter_mut().flatten().map(|tree| &mut tree.path))
        {
            if let Some(relative) = path.strip_prefix(&alias) {
                *path = format!("{directory}/{relative}");
            }
        }
    }
    Ok(Some(CheckoutInTrash {
        root,
        checkout,
        item,
        worktrees,
    }))
}

pub async fn restore_checkout(
    trash: &str,
    id: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some(trashed) = checkout_in_trash(trash, id).await? else {
        return Ok(skipped(SkipReason::NotInTrash));
    };
    let item = &trashed.item;
    let Some(worktrees) = &trashed.worktrees else {
        return Ok(failed(format!(
            "FleetFrog already started deleting this checkout, so it can't be restored. Any files that are left are in {}. Delete it permanently to finish.",
            store::item_directory(&trashed.root, id)
        )));
    };
    let planned = match super::moves::plan_with_worktrees(
        &trashed.checkout,
        &paths::join(&trashed.checkout, ".git"),
        worktrees.clone(),
        &item.original_path,
        |worktree| {
            item.worktrees
                .iter()
                .find(|entry| entry.trashed_path == worktree)
                .map(|entry| entry.original_path.clone())
        },
        WhenTaken::Number,
    )
    .await?
    {
        Ok(planned) => planned,
        Err(refused) => return Ok(refused),
    };
    if let Some(problem) = worktree_problem(item, worktrees, true) {
        return Ok(problem);
    }

    let moved = match perform_checkout_move(&planned, context).await {
        Err(outcome) => return Ok(outcome),
        Ok(moved) => moved,
    };
    let _ = std::fs::remove_file(paths::join(
        &store::item_directory(&trashed.root, id),
        "verifying",
    ));
    store::forget_trash_item(&trashed.root, id);
    store::forget_disk(trash, id);
    if let Some(problem) = moved.problem {
        return Ok(problem);
    }
    if planned.main.to != item.original_path
        && let Some(tree) = crate::inspect::unavailable_worktree(worktrees)
    {
        return Ok(failed(format!(
            "Restored the checkout to {}. The worktree at {} may still point to {}. Check which checkout owns it before repairing the Git link.",
            planned.main.to, tree.path, item.original_path
        )));
    }

    Ok(succeeded(ActionResult::Restored {
        path: Some(planned.main.to),
        branch: None,
    }))
}

/// Why deleting the trashed checkout would take something else with it, or None when it wouldn't.
async fn purge_problem(
    trashed: &CheckoutInTrash,
    worktrees: &[LinkedWorktree],
    id: &str,
) -> Result<Option<ActionOutcome>, GitError> {
    let item = &trashed.item;
    if let Some(message) =
        git::registration_problem(&paths::join(&trashed.checkout, ".git"), worktrees.len()).await?
    {
        return Ok(Some(failed(message)));
    }
    git::check_broken_worktrees(&trashed.checkout, worktrees)?;
    if let Some(problem) = worktree_problem(item, worktrees, false) {
        return Ok(Some(problem));
    }
    if let Some(message) = crate::inspect::unavailable_worktree_problem(worktrees) {
        return Ok(Some(failed(message)));
    }
    let directory = store::item_directory(&trashed.root, id);
    if let Some(external) = worktrees.iter().find(|tree| {
        tree.state == WorktreeState::Present && !paths::is_within(&tree.path, &directory)
    }) {
        return Ok(Some(failed(format!(
            "The worktree at {} still uses this checkout. Restore the checkout before emptying the trash.",
            external.path
        ))));
    }
    let roots = crate::inspect::repository_paths(&directory).await?;
    let nested = roots.into_iter().find(|path| {
        path != std::path::Path::new(&trashed.checkout)
            && !item
                .worktrees
                .iter()
                .any(|tree| std::path::Path::new(&tree.trashed_path) == path)
    });

    Ok(nested.map(|nested| {
        failed(format!(
            "Restore this checkout and move the nested repository at {} out before emptying the trash.",
            nested.display()
        ))
    }))
}

/// Deletes a trashed checkout for good.
pub async fn purge_checkout(
    home: &str,
    trash: &str,
    id: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some(trashed) = checkout_in_trash(trash, id).await? else {
        return Ok(skipped(SkipReason::NotInTrash));
    };

    let item = &trashed.item;
    if !std::fs::symlink_metadata(paths::join(
        &store::item_directory(&trashed.root, id),
        "verifying",
    ))
    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(failed(
            "The archive check was interrupted. Restore this copy before archiving it again.",
        ));
    }
    if let Err(problem) = Mounts::refuse_under(&store::item_directory(&trashed.root, id)).await {
        return Ok(failed(problem));
    }
    let checked_checkout = if let Some(worktrees) = &trashed.worktrees {
        if let Some(problem) = purge_problem(&trashed, worktrees, id).await? {
            return Ok(problem);
        }
        Some(trashed.checkout.as_str())
    } else {
        None
    };

    let archive_guard = if let Some(record) =
        store::archived_copy(&trashed.root, id).map_err(|e| GitError::Failed(e.to_string()))?
    {
        let original = checked_checkout.map(str::to_owned);
        match super::shared::check_before_purge(home.to_owned(), record, original).await {
            Ok(guard) => Some(guard),
            Err(message) => return Ok(failed(message)),
        }
    } else {
        None
    };
    if let Err(problem) = store::remove_trash_item(&trashed.root, id, checked_checkout).await {
        return Ok(failed(problem));
    }

    drop(archive_guard);
    store::forget_disk(trash, id);
    context
        .output
        .write(&format!("Deleted {} from the trash\n", item.original_path));

    Ok(succeeded(ActionResult::Purged))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[tokio::test]
    async fn deleting_caches_skips_one_on_a_drive_mounted_inside_the_folder() {
        let home = Sandbox::new();
        let mount = home.path("repo/share");
        for folder in ["repo/share/build", "repo/build"] {
            std::fs::create_dir_all(home.path(folder)).unwrap();
            std::fs::write(home.path(&format!("{folder}/output")), "x").unwrap();
        }
        Mounts::pretend(&mount, true);

        let caches = ["build/".to_owned(), "share/build/".to_owned()];
        let (_, problems) = remove_caches(&home.path("repo"), &caches, None).await;

        assert_eq!(
            problems,
            ["share/build/ is on a drive mounted inside this folder"]
        );
        assert!(std::fs::exists(home.path("repo/share/build/output")).unwrap());
        assert!(!std::fs::exists(home.path("repo/build")).unwrap());
        Mounts::pretend(&mount, false);
    }

    #[tokio::test]
    async fn a_trash_folder_reached_through_a_link_still_protects_a_mounted_drive() {
        let home = Sandbox::new();
        let mount = home.path("disk/trash/repo/share");
        std::fs::create_dir_all(home.path("disk/trash/repo/share/build")).unwrap();
        std::fs::write(home.path("disk/trash/repo/share/build/output"), "x").unwrap();
        std::os::unix::fs::symlink(home.path("disk/trash"), home.path("trash")).unwrap();
        Mounts::pretend(&mount, true);

        let caches = ["share/build/".to_owned()];
        let (_, problems) = remove_caches(&home.path("trash/repo"), &caches, None).await;
        let refused = Mounts::refuse_under(&home.path("trash/repo")).await;

        assert_eq!(
            problems,
            ["share/build/ is on a drive mounted inside this folder"]
        );
        assert!(std::fs::exists(home.path("trash/repo/share/build/output")).unwrap());
        assert!(
            refused
                .unwrap_err()
                .contains(&home.path("trash/repo/share")),
        );
        Mounts::pretend(&mount, false);
    }
}
