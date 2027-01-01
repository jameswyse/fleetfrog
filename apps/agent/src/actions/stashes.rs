//! The stash trash: dropping stashes into it, and restoring or purging them.

use crate::checkout_disks::{ClosedFolders, Mounts};
use crate::git::CheckoutLocation;
use crate::process::{GitAction, GitError, run_git, run_git_action};
use crate::protocol::{
    ActionOutcome, ActionResult, Count, DROPPED_STASH_PREFIX, SkipReason, StashAtCommit, failed,
    parse_dropped_stash_ref, skipped, succeeded,
};
use crate::time::Utc;

use super::Context;
use super::git_actions::ref_commit;

pub async fn stash_including_untracked(
    path: &str,
    message: &str,
    context: &Context<'_>,
) -> Result<(), GitError> {
    if !crate::discovery::git_metadata_survives(path, std::path::Path::new(path)) {
        return Err(GitError::Failed("Move the separate Git directory outside the checkout before stashing or discarding changes.".into()));
    }
    check_stash_empties_no_drive(path, UntrackedFiles::Stashed).await?;
    run_git_action(
        GitAction::new(
            path,
            &["stash", "push", "--include-untracked", "--message", message],
            context.output,
        ),
        context.cancel,
    )
    .await
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum UntrackedFiles {
    Stashed,
    LeftInPlace,
}

pub async fn check_stash_empties_no_drive(
    path: &str,
    untracked_files: UntrackedFiles,
) -> Result<(), GitError> {
    let mounts = Mounts::under(path, ClosedFolders::Skipped)
        .await
        .map_err(GitError::Failed)?;

    for mount in mounts.iter().filter(|mount| *mount != path) {
        let in_any_case = format!(":(icase,literal){mount}");
        let pathspec = format!(":(literal){mount}");
        let staged = [
            "diff-index",
            "--cached",
            "--name-only",
            "--no-renames",
            "--diff-filter=A",
            "HEAD",
            "--",
            &in_any_case,
        ];
        let untracked = ["clean", "--dry-run", "-d", "--", &pathspec];
        let clears_drive = !run_git(path, &staged).await?.is_empty()
            || untracked_files == UntrackedFiles::Stashed
                && run_git(path, &untracked)
                    .await?
                    .lines()
                    .any(|line| line.starts_with("Would remove "));

        if clears_drive {
            return Err(GitError::Failed(format!(
                "Stashing or discarding now would also clear the drive mounted at {mount}. Nothing was changed. Unmount the drive, or unstage its files, add its folder to .gitignore and commit that, then try again."
            )));
        }
    }

    Ok(())
}

pub async fn check_stash_overwrites_nothing(path: &str) -> Result<(), GitError> {
    let overwritten = crate::inspect::untracked_files_a_stash_overwrites(path).await?;

    if !overwritten.is_empty() {
        return Err(GitError::Failed(format!(
            "These untracked files are where Git would put a tracked file or folder back, so stashing or discarding now could lose them for good: {}. Commit or move them, then try again.",
            overwritten.join(", ")
        )));
    }

    Ok(())
}

pub async fn check_stash_saves_every_edit(path: &str) -> Result<(), GitError> {
    check_stash_overwrites_nothing(path).await?;

    let lost = crate::inspect::tracked_files_a_stash_loses(path).await?;

    if lost.is_empty() {
        return Ok(());
    }

    Err(GitError::Failed(format!(
        "Git is set to ignore changes to these files, so stashing or discarding now would lose them for good: {}. Run git update-index --no-assume-unchanged on them, then try again.",
        lost.join(", ")
    )))
}

pub async fn stash_tip(cwd: &str) -> Result<Option<String>, GitError> {
    let sha = run_git(cwd, &["stash", "list", "-1", "--format=%H"]).await?;
    let sha = sha.trim();

    Ok((!sha.is_empty()).then(|| sha.to_string()))
}

/// The newest stash and every dropped stash in the trash, with the commit each one is.
async fn saved_changes(location: &CheckoutLocation) -> Result<Vec<String>, GitError> {
    let refs = run_git(
        &location.common_directory,
        &[
            "--git-dir=.",
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            "refs/stash",
            DROPPED_STASH_PREFIX,
        ],
    )
    .await?;

    Ok(refs.lines().map(String::from).collect())
}

/// Runs an action that saves uncommitted changes before anything else. When it fails after that,
/// the message also says where the changes went, so they don't look lost.
pub async fn say_where_changes_went(
    location: &CheckoutLocation,
    action: impl Future<Output = Result<ActionOutcome, GitError>>,
) -> Result<ActionOutcome, GitError> {
    let before = saved_changes(location).await;
    let outcome = action.await;
    let (Ok(ActionOutcome::Failed { message }) | Err(GitError::Failed(message))) = &outcome else {
        return outcome;
    };
    let (Ok(before), Ok(mut saved)) = (before, saved_changes(location).await) else {
        return outcome;
    };

    saved.retain(|change| !before.contains(change));

    let place = if saved
        .iter()
        .any(|change| change.starts_with(DROPPED_STASH_PREFIX))
    {
        "A new stash is in the Trash."
    } else if saved.is_empty() {
        return outcome;
    } else {
        "Git created a new stash."
    };

    Ok(failed(format!("{place} {message}")))
}

pub async fn trash_new_stash(
    cwd: &str,
    before: Option<&str>,
    context: &Context<'_>,
) -> Result<bool, GitError> {
    let Some(sha) = stash_tip(cwd).await? else {
        return Ok(false);
    };

    if before == Some(sha.as_str()) {
        return Ok(false);
    }

    let kept = format!("{DROPPED_STASH_PREFIX}{}/0", Utc::now().millis());

    keep_and_drop(cwd, &kept, &sha, "stash@{0}", context).await?;
    Ok(true)
}

async fn keep_and_drop(
    cwd: &str,
    kept: &str,
    sha: &str,
    entry: &str,
    context: &Context<'_>,
) -> Result<(), GitError> {
    run_git_action(
        GitAction::new(cwd, &["update-ref", kept, sha, ""], context.output),
        context.cancel,
    )
    .await?;
    if ref_commit(cwd, entry).await.as_deref() != Some(sha) {
        return Err(stash_list_changed());
    }

    drop_stash(cwd, sha, entry, context).await
}

fn stash_list_changed() -> GitError {
    GitError::Failed(
        "The stash list changed. Refresh it and select the stash again. A copy is in Trash.".into(),
    )
}

async fn drop_stash(
    cwd: &str,
    sha: &str,
    entry: &str,
    context: &Context<'_>,
) -> Result<(), GitError> {
    let report = run_git(cwd, &["stash", "drop", entry]).await?;
    let dropped = report
        .trim_end()
        .strip_suffix(')')
        .and_then(|text| text.rsplit_once('('))
        .map_or(sha, |(_, commit)| commit);

    if dropped == sha {
        return Ok(());
    }

    store_stash(cwd, dropped, context).await?;
    Err(stash_list_changed())
}

async fn store_stash(cwd: &str, sha: &str, context: &Context<'_>) -> Result<(), GitError> {
    let message = run_git(cwd, &["log", "-1", "--format=%s", sha]).await?;

    run_git_action(
        GitAction::new(
            cwd,
            &["stash", "store", "--message", message.trim(), sha],
            context.output,
        ),
        context.cancel,
    )
    .await
}

/// The commit each stash is, by index, newest first as `git stash list` numbers them.
async fn stash_commits(location: &CheckoutLocation) -> Result<Vec<String>, GitError> {
    Ok(run_git(&location.path, &["stash", "list", "--format=%H"])
        .await?
        .split('\n')
        .filter(|sha| !sha.is_empty())
        .map(String::from)
        .collect())
}

pub async fn drop_stashes(
    location: &CheckoutLocation,
    stashes: &[StashAtCommit],
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let dropped_at = Utc::now().millis();
    let mut dropped: Count = 0;

    for StashAtCommit { index, sha } in stashes {
        let Some(current) = stash_commits(location)
            .await?
            .iter()
            .position(|commit| commit == sha)
        else {
            continue;
        };
        let kept = format!("{DROPPED_STASH_PREFIX}{dropped_at}/{index}");
        let entry = format!("stash@{{{current}}}");

        keep_and_drop(&location.path, &kept, sha, &entry, context).await?;
        dropped += 1;
    }

    Ok(if dropped == 0 {
        skipped(SkipReason::NoSuchStash)
    } else {
        succeeded(ActionResult::StashesDropped {
            stashes: dropped,
            missing: stashes.len() as Count - dropped,
        })
    })
}

/// The commit a dropped-stash ref keeps, or None when it isn't one or is gone.
async fn dropped_stash_commit(location: &CheckoutLocation, dropped: &str) -> Option<String> {
    parse_dropped_stash_ref(dropped)?;
    ref_commit(&location.path, dropped).await
}

/// Puts a dropped stash back at the top of the stash list, with its message.
pub async fn restore_stash(
    location: &CheckoutLocation,
    dropped: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some(sha) = dropped_stash_commit(location, dropped).await else {
        return Ok(skipped(SkipReason::NotInTrash));
    };

    store_stash(&location.path, &sha, context).await?;
    run_git_action(
        GitAction::new(
            &location.path,
            &["update-ref", "-d", dropped, &sha],
            context.output,
        ),
        context.cancel,
    )
    .await?;

    Ok(succeeded(ActionResult::Restored {
        path: None,
        branch: None,
    }))
}

/// Forgets a dropped stash. Its commits go once Git's garbage collection finds them unreachable.
pub async fn purge_stash(
    location: &CheckoutLocation,
    dropped: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some(sha) = dropped_stash_commit(location, dropped).await else {
        return Ok(skipped(SkipReason::NotInTrash));
    };

    run_git_action(
        GitAction::new(
            &location.path,
            &["update-ref", "-d", dropped, &sha],
            context.output,
        ),
        context.cancel,
    )
    .await?;

    Ok(succeeded(ActionResult::Purged))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cancel::Cancel;
    use crate::output::ActionOutput;
    use std::path::PathBuf;
    use std::process::Command;

    fn git(cwd: &PathBuf, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
            .args(args)
            .current_dir(cwd)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();

        assert!(output.status.success(), "git {args:?} failed");
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    #[tokio::test]
    async fn a_renumbered_stash_is_never_dropped_in_place_of_the_selected_commit() {
        let home = crate::test_support::Sandbox::new();
        let root = PathBuf::from(home.path(""));
        git(&root, &["init", "-q", "-b", "main"]);
        git(&root, &["commit", "--allow-empty", "-m", "initial"]);
        let linked = home.path("linked");
        git(&root, &["worktree", "add", "-b", "topic", &linked]);
        std::fs::write(root.join("file"), "first").unwrap();
        git(&root, &["stash", "push", "-u", "--", "file"]);
        let selected = git(&root, &["rev-parse", "refs/stash"]);
        std::fs::write(home.path("linked/precious"), "second").unwrap();
        git(&PathBuf::from(linked), &["stash", "push", "-u"]);
        let before = git(&root, &["stash", "list", "--format=%H %gs"]);
        let context = Context {
            guard: None,
            cleanup: None,
            cancel: &Cancel::new(),
            output: &ActionOutput::new(),
        };
        let result = keep_and_drop(
            &home.path(""),
            &format!("{DROPPED_STASH_PREFIX}123/0"),
            &selected,
            "stash@{0}",
            &context,
        )
        .await;
        assert_eq!(git(&root, &["stash", "list", "--format=%H %gs"]), before);
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn a_stash_dropped_in_place_of_the_selected_one_goes_back_on_the_list() {
        let home = crate::test_support::Sandbox::new();
        let root = PathBuf::from(home.path(""));
        git(&root, &["init", "-q", "-b", "main"]);
        git(&root, &["commit", "--allow-empty", "-m", "initial"]);
        std::fs::write(root.join("file"), "first").unwrap();
        git(&root, &["stash", "push", "-u"]);
        let selected = git(&root, &["rev-parse", "refs/stash"]);
        std::fs::write(root.join("file"), "second").unwrap();
        git(&root, &["stash", "push", "-u", "-m", "pushed meanwhile"]);
        let before = git(&root, &["stash", "list", "--format=%H %gs"]);
        let context = Context {
            guard: None,
            cleanup: None,
            cancel: &Cancel::new(),
            output: &ActionOutput::new(),
        };

        let result = drop_stash(&home.path(""), &selected, "stash@{0}", &context).await;

        assert!(matches!(result, Err(GitError::Failed(_))), "{result:?}");
        assert_eq!(git(&root, &["stash", "list", "--format=%H %gs"]), before);
    }

    #[tokio::test]
    async fn trashes_only_a_stash_the_push_made() {
        let root = std::env::temp_dir().join(format!(
            "fleetfrog-stashes-{}-{}",
            std::process::id(),
            Utc::now().millis()
        ));

        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        std::fs::write(root.join("readme.md"), "one\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "First"]);
        std::fs::write(root.join("readme.md"), "kept\n").unwrap();
        git(&root, &["stash", "push", "-q", "-m", "user stash"]);

        let cwd = root.to_str().unwrap();
        let output = ActionOutput::new();
        let cancel = Cancel::new();
        let context = Context {
            guard: None,
            cleanup: None,
            output: &output,
            cancel: &cancel,
        };
        let before = stash_tip(cwd).await.unwrap();

        assert!(before.is_some());
        assert!(
            !trash_new_stash(cwd, before.as_deref(), &context)
                .await
                .unwrap()
        );
        assert!(git(&root, &["stash", "list"]).contains("user stash"));

        std::fs::write(root.join("readme.md"), "discarded\n").unwrap();
        git(&root, &["stash", "push", "-q", "-m", "discarded"]);

        assert!(
            trash_new_stash(cwd, before.as_deref(), &context)
                .await
                .unwrap()
        );
        assert_eq!(
            git(&root, &["stash", "list", "--format=%s"]),
            "On main: user stash"
        );
        assert!(
            git(&root, &["for-each-ref", "--format=%(refname)"]).contains(DROPPED_STASH_PREFIX)
        );

        std::fs::remove_dir_all(&root).unwrap();
    }
}
