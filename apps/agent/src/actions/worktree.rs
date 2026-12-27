use super::archive::Folders;
use super::git_actions::{delete_branches, ref_commit};
use crate::discovery::recovery_checkout;
use crate::git::{git_file_target, list_worktrees, read_operation};
use crate::inspect::{inspect_worktree, read_uncommitted_files};
use crate::process::{GitAction, GitError, run_git_action};
use crate::protocol::{
    ActionOutcome, ActionResult, BranchAtCommit, Operation, SkipReason, WorktreeInspection, failed,
    skipped, succeeded,
};
use crate::time::{Utc, stash_date};

use super::Context;
use super::detached::keep_detached_commits;
use super::stashes::{
    check_stash_overwrites_nothing, say_where_changes_went, stash_including_untracked, stash_tip,
    trash_new_stash,
};

/// Git needs forcing twice to remove a locked worktree, and once to forget a missing one.
fn force_flags(inspection: &WorktreeInspection) -> &'static [&'static str] {
    if inspection.locked.is_some() {
        &["--force", "--force"]
    } else if inspection.missing.is_some() {
        &["--force"]
    } else {
        &[]
    }
}

async fn operation_in_progress(worktree: &str) -> Option<Operation> {
    let marked = git_file_target(worktree).and_then(|directory| read_operation(&directory));
    if marked.is_some() {
        return marked;
    }

    let squash_merge_autostash = ref_commit(worktree, "MERGE_AUTOSTASH").await;
    squash_merge_autostash.map(|_| Operation::Merge)
}

pub async fn remove_worktree(
    folders: &Folders,
    repository: &crate::git::CheckoutLocation,
    worktree: &str,
    fingerprint: &str,
    discard_changes: bool,
    delete_branch: Option<&BranchAtCommit>,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    say_where_changes_went(repository, async {
        let survivor = recovery_checkout(
            repository,
            worktree,
            &folders.roots,
            folders.archive_folder.as_deref(),
        )
        .await?;
        let path = &survivor.path;

        if !list_worktrees(path)
            .await?
            .iter()
            .any(|record| record.path == worktree)
        {
            return Ok(skipped(SkipReason::NoSuchWorktree));
        }

        let uncommitted_before = read_uncommitted_files(worktree).await.ok();
        let Some(inspection) =
            inspect_worktree(path, &repository.common_directory, worktree, context.cancel).await?
        else {
            return Ok(skipped(SkipReason::NoSuchWorktree));
        };

        if inspection.fingerprint != fingerprint {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }

        if let Some(nested) = &inspection.nested_repository {
            return Ok(failed(crate::inspect::nested_repository_problem(nested)));
        }

        if let Some(operation) = operation_in_progress(worktree).await {
            return Ok(skipped(SkipReason::OperationInProgress { operation }));
        }

        if let Some(target) = delete_branch
            && (inspection.branch.as_ref() != Some(&target.name)
                || inspection.sha.as_ref() != Some(&target.sha))
        {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }

        let changed_files = inspection.changed_files + inspection.untracked_files;
        let mut discarded = false;

        if changed_files > 0 {
            let verb = if discard_changes {
                "Discarded"
            } else {
                "Stashed"
            };
            let message = format!(
                "{verb} from FleetFrog before removing the worktree at {worktree} on {}",
                stash_date(Utc::now())
            );

            check_stash_overwrites_nothing(worktree).await?;

            let before = stash_tip(worktree).await?;

            stash_including_untracked(worktree, &message, context).await?;

            if discard_changes {
                discarded = trash_new_stash(worktree, before.as_deref(), context).await?;
            }
        }

        let saved_commits = match (&inspection.branch, &inspection.sha) {
            (None, Some(sha)) => keep_detached_commits(path, sha, context).await?,
            _ => 0,
        };
        let unchanged = list_worktrees(path).await?.into_iter().any(|record| {
            record.path == worktree
                && record.sha == inspection.sha
                && record.branch == inspection.branch
                && record.locked == inspection.locked
                && record.prunable == inspection.missing.is_some()
        });
        let changed = || {
            if changed_files == 0 {
                skipped(SkipReason::ChangedSinceInspection)
            } else {
                failed("The worktree changed during cleanup. It was kept.")
            }
        };

        if !unchanged {
            return Ok(changed());
        }
        if inspection.missing.is_none() {
            if let Some(nested) = crate::inspect::nested_repository(worktree).await? {
                return Ok(failed(crate::inspect::nested_repository_problem(&nested)));
            }
            if !crate::git::links_back(worktree, &repository.common_directory) {
                return Ok(changed());
            }

            let now = read_uncommitted_files(worktree).await?;
            let nothing_saved_since = !now.has_changes
                && uncommitted_before
                    .is_some_and(|before| before.not_stashed_digest == now.not_stashed_digest);

            if !nothing_saved_since {
                return Ok(changed());
            }
        }
        let (stashed_files, discarded_files) = match (discard_changes, discarded) {
            (false, _) => (changed_files, 0),
            (true, true) => (0, changed_files),
            (true, false) => (0, 0),
        };

        let mut args = vec!["worktree", "remove"];

        args.extend(force_flags(&inspection));
        args.push(worktree);
        run_git_action(GitAction::new(path, &args, context.output), context.cancel).await?;

        let branch_deleted = if let Some(target) = delete_branch {
            match delete_branches(&survivor, std::slice::from_ref(target), context).await {
                Ok(ActionOutcome::Succeeded { .. }) => true,
                Ok(_) => false,
                Err(error) => {
                    crate::log::warning(
                        "Removed the worktree but could not move its branch to the Trash",
                        format!("{error:?}"),
                    );
                    false
                }
            }
        } else {
            false
        };

        Ok(succeeded(ActionResult::WorktreeRemoved {
            branch_deleted,
            stashed_files,
            discarded_files,
            saved_commits,
            deleted_ignored: inspection.ignored.total,
        }))
    })
    .await
}
