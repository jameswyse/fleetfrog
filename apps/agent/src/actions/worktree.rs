use super::archive::Folders;
use super::git_actions::delete_branches;
use crate::checkout_disks::Mounts;
use crate::discovery::recovery_checkout;
use crate::git::{
    git_directories, git_file_target, linked_git_file, list_worktrees, read_operation,
};
use crate::inspect::{inspect_worktree, read_uncommitted_files};
use crate::output::ActionOutput;
use crate::process::{GitAction, GitError, run_git, run_git_action};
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

fn worktree_directory(common: &str, inspection: &WorktreeInspection) -> Option<String> {
    if inspection.missing.is_none() {
        return git_file_target(&inspection.path)?
            .into_os_string()
            .into_string()
            .ok();
    }
    let target = crate::paths::join(&inspection.path, ".git");
    git_directories(common).into_iter().skip(1).find(|dir| {
        linked_git_file(dir.as_ref())
            .is_ok_and(|file| crate::paths::normalize(&file.to_string_lossy()) == target)
    })
}

pub(super) async fn operation_in_progress(path: &str, directory: &str) -> Option<Operation> {
    if let Some(operation) = read_operation(directory.as_ref()) {
        return Some(operation);
    }
    if std::path::Path::new(directory)
        .join("MERGE_AUTOSTASH")
        .is_file()
    {
        return Some(Operation::Merge);
    }
    for (name, operation) in [
        ("MERGE_AUTOSTASH", Operation::Merge),
        ("CHERRY_PICK_HEAD", Operation::CherryPick),
        ("REVERT_HEAD", Operation::Revert),
    ] {
        if run_git(
            path,
            &[
                "--git-dir",
                directory,
                "show-ref",
                "--verify",
                "--quiet",
                name,
            ],
        )
        .await
        .is_ok()
        {
            return Some(operation);
        }
    }
    None
}

async fn private_tips(path: &str, directory: &str) -> Result<String, GitError> {
    Ok(run_git(
        path,
        &[
            "--git-dir",
            directory,
            "rev-list",
            "--no-walk",
            "--glob=refs/worktree/*",
            "--glob=refs/bisect/*",
            "--glob=refs/rewritten/*",
        ],
    )
    .await?)
}

async fn unique_reflog_commit(
    survivor: &str,
    worktree: &str,
    context: &Context<'_>,
) -> Result<bool, GitError> {
    let tips = run_git(
        worktree,
        &["rev-list", "--single-worktree", "--reflog", "--no-walk"],
    )
    .await?;
    let output = ActionOutput::capturing();
    let args = [
        "rev-list",
        "--single-worktree",
        "--stdin",
        "--not",
        "--all",
        "--reflog",
        "-1",
    ];
    let mut action = GitAction::new(survivor, &args, &output);
    action.input = Some(tips);
    run_git_action(action, context.cancel).await?;
    Ok(!output.captured().trim().is_empty())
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

        Mounts::refuse_under(worktree)
            .await
            .map_err(GitError::Failed)?;

        let uncommitted_before = read_uncommitted_files(worktree).await.ok();
        let Some(inspection) =
            inspect_worktree(path, &repository.common_directory, worktree, context.cancel).await?
        else {
            return Ok(skipped(SkipReason::NoSuchWorktree));
        };

        if let Some(target) = context.cleanup {
            if target.build_stamp.is_none() {
                return Ok(failed("Measure this worktree again before removing it."));
            }
            if inspection.locked.is_some() || inspection.missing.is_some() {
                return Ok(failed("This worktree is locked or missing."));
            }
            if inspection.changed_files > 0 || inspection.untracked_files > 0 {
                return Ok(failed("This worktree has uncommitted changes or untracked files."));
            }
            if inspection.unreachable_commits > 0 {
                return Ok(failed("Only this worktree holds some commits. Create a branch for them first."));
            }
        }
        if inspection.fingerprint != fingerprint {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }

        if let Some(nested) = &inspection.nested_repository {
            return Ok(failed(crate::inspect::nested_repository_problem(nested)));
        }

        let Some(directory) = worktree_directory(&repository.common_directory, &inspection) else {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        };
        if let Some(operation) = operation_in_progress(path, &directory).await {
            if inspection.missing.is_some() {
                return Ok(failed("Git still has an operation in progress in this missing worktree. Reconnect or restore the folder, then finish or abort the operation."));
            }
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

        let tips = private_tips(path, &directory).await?;
        let mut saved_commits = 0;
        if context.cleanup.is_none() {
            saved_commits = match (&inspection.branch, &inspection.sha) {
                (None, Some(sha)) => keep_detached_commits(path, sha, context).await?,
                _ => 0,
            };
            for sha in tips.lines() {
                saved_commits += keep_detached_commits(path, sha, context).await?;
            }
        }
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
        if tips != private_tips(path, &directory).await?
            || operation_in_progress(path, &directory).await.is_some()
        {
            return Ok(changed());
        }
        let (stashed_files, discarded_files) = match (discard_changes, discarded) {
            (false, _) => (changed_files, 0),
            (true, true) => (0, changed_files),
            (true, false) => (0, 0),
        };

        if let Some(target) = context.cleanup {
            for sha in tips.lines().chain(inspection.sha.as_deref()) {
                if super::detached::count_detached_commits(path, sha).await? > 0 {
                    return Ok(failed("Only this worktree holds some commits. Create a branch for them first."));
                }
            }
            if unique_reflog_commit(path, worktree, context).await? {
                return Ok(failed("Only this worktree's reflog holds some commits. Create a branch for them first."));
            }
            target.remove_reviewed_worktree(path,worktree, &repository.common_directory,context).await?;
        } else {
            let mut args = vec!["worktree", "remove"];
            args.extend(force_flags(&inspection));
            args.push(worktree);
            Mounts::refuse_under(worktree)
                .await
                .map_err(GitError::Failed)?;
            run_git_action(GitAction::new(path, &args, context.output), context.cancel).await?;
        }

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
