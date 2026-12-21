use std::fs;
use std::process::Command;

use crate::git::{CheckoutLocation, read_git_status};
use crate::inspect::{Fetch, inspect_checkout, inspect_worktree};
use crate::process::Cancel;
use crate::protocol::{Head, Operation, Placement, Upstream, Worktree, WorktreeState};
use crate::test_support::Sandbox;

#[tokio::test]
async fn discovers_main_and_linked_checkouts_and_reads_their_git_state() {
    let home = Sandbox::new();
    let root = home.path("projects");
    let archive = home.path("Archive");
    assert!(
        Command::new("bash")
            .arg("tests/fixtures/repositories.sh")
            .arg(&root)
            .status()
            .unwrap()
            .success()
    );
    fs::write(
        home.path("Archive/kept/.git/fleetfrog-archive.json"),
        r#"{"originalPath":"/projects/kept","archivedAt":"2026-09-27T04:05:00.000Z"}"#,
    )
    .unwrap();

    let discovery = crate::discovery::discover_checkouts(&[root], Some(&archive)).await;
    discovery.complete.unwrap();
    let found = discovery.locations;
    let prefix = home.path("");
    let mut paths: Vec<_> = found
        .iter()
        .map(|c| c.path.strip_prefix(&prefix).unwrap())
        .collect();
    paths.sort_unstable();
    assert_eq!(
        paths,
        [
            "Archive/kept",
            "Archive/kept/nested-tree",
            "projects/a/b/c/d/shallow",
            "projects/conflicted",
            "projects/detached",
            "projects/shop",
            "projects/shop-detached",
            "projects/shop-feature",
            "projects/shop/nested-tree",
            "projects/unborn",
            "projects/with spaces"
        ]
    );
    let at = |name: &str| found.iter().find(|c| c.path == home.path(name)).unwrap();
    assert_eq!(
        at("Archive/kept").placement,
        Placement::Archive {
            original_path: Some("/projects/kept".into()),
            archived_at: Some(crate::time::Utc::parse("2026-09-27T04:05:00.000Z").unwrap())
        }
    );
    let unborn = at("projects/unborn");
    assert_eq!(
        unborn.origin_url.as_deref(),
        Some("https://gitlab.com/group/sub/Unborn.git")
    );
    assert_eq!(unborn.identity.key(), "remote:gitlab.com/group/sub/unborn");
    let empty = read_git_status(unborn).await.unwrap();
    assert_eq!(
        empty.head,
        Head::Unborn {
            name: "trunk".into()
        }
    );
    assert!(empty.last_commit.is_none());

    let detached = read_git_status(at("projects/detached")).await.unwrap();
    assert_eq!(detached.head, Head::Detached);
    assert_eq!(detached.last_commit.unwrap().subject, "One");
    let conflict = read_git_status(at("projects/conflicted")).await.unwrap();
    assert_eq!(conflict.operation, Some(Operation::Merge));
    let file = &conflict.changed.items[0];
    assert_eq!(
        (file.path.as_str(), file.staged, file.unstaged),
        ("file.txt", "U", "U")
    );

    let shop = at("projects/shop");
    assert_eq!(shop.identity.key(), "remote:github.com/acme/shop");
    let feature = at("projects/shop-feature");
    assert_eq!(feature.identity, shop.identity);
    assert_eq!(
        feature.worktree,
        Worktree::Linked {
            main_path: shop.path.clone()
        }
    );
    let linked = read_git_status(feature).await.unwrap();
    assert!(linked.worktrees.is_empty());
    assert_eq!(linked.deleted_branches.total, 2);
    check_diverged_branch(shop).await;
    check_inspections(shop, &home).await;
}

async fn check_diverged_branch(shop: &CheckoutLocation) {
    let mut status = read_git_status(shop).await.unwrap();
    assert_eq!(
        status.head,
        Head::Branch {
            name: "main".into(),
            upstream: Some(Upstream {
                name: "origin/main".into(),
                ahead: 1,
                behind: 2,
                gone: false
            })
        }
    );
    assert_eq!(status.default_branch.as_deref(), Some("main"));
    assert!(status.last_fetched_at.is_some());
    let branch = |name| {
        status
            .branches
            .items
            .iter()
            .find(|b| b.name == name)
            .unwrap()
    };
    assert!(branch("gone").upstream.as_ref().unwrap().gone);
    let merged = branch("merged").tip.as_ref().unwrap();
    assert!(merged.pushed && merged.merged);
    let local = branch("main").tip.as_ref().unwrap();
    assert!(!local.pushed && !local.merged);
    assert_eq!(local.local_commits, 1);
    let changes: Vec<_> = status
        .changed
        .items
        .iter()
        .map(|f| {
            (
                f.path.as_str(),
                f.original_path.as_deref(),
                f.staged,
                f.unstaged,
            )
        })
        .collect();
    assert_eq!(
        changes,
        [
            ("renamed.txt", Some("rename-me.txt"), "R", "."),
            ("tracked.txt", None, "M", "M")
        ]
    );
    assert_eq!(
        status.untracked.items,
        [".gitignore", "nested-tree/", "untracked.txt"]
    );
    assert_eq!(status.stashes.total, 2);
    assert!(status.stashes.items[0].message.ends_with("second stash"));
    assert_eq!(
        status.dropped_stashes.items[0].sha,
        *status.stashes.items[0].sha.as_ref().unwrap()
    );
    assert_eq!(status.deleted_branches.total, 2);
    assert!(
        status
            .deleted_branches
            .items
            .iter()
            .any(|b| b.name == "feature/nested")
    );
    assert_eq!(status.worktrees.len(), 4);
    assert!(status.worktrees.iter().any(
        |w| w.state == WorktreeState::Missing && w.branch.as_deref() == Some("missing-branch")
    ));
    status.branches.items.retain(|b| b.name != "main");
    assert!(
        crate::github::local_branch_names(&status)
            .iter()
            .any(|b| b == "main")
    );
}

async fn check_inspections(shop: &CheckoutLocation, home: &Sandbox) {
    let cancel = Cancel::new();
    let inspect = || inspect_checkout(shop, Fetch::NotAllowed, &cancel);
    let before = inspect().await.unwrap();
    assert_eq!(
        (before.changed_files, before.untracked_files, before.stashes),
        (2, 3, 2)
    );
    assert_eq!(before.linked_worktrees, 3);
    assert_eq!(before.caches[0].path, "node_modules/");
    assert_eq!(before.unpushed_branches[0].name, "main");
    let worktree = |name| inspect_worktree(&shop.path, &shop.common_directory, name, &cancel);
    let missing_path = home.path("projects/shop-missing");
    let missing = worktree(&missing_path).await.unwrap().unwrap();
    assert!(!missing.missing.unwrap().parent_missing);
    let detached_path = home.path("projects/shop-detached");
    let detached = worktree(&detached_path).await.unwrap().unwrap();
    assert!(detached.branch.is_none());
    assert_eq!(detached.unreachable_commits, 1);
    let feature = home.path("projects/shop-feature");
    let locked = worktree(&feature).await.unwrap().unwrap();
    assert_eq!(locked.locked.as_deref(), Some("on a USB drive"));
    fs::write(home.path("projects/shop-feature/new"), "new").unwrap();
    let changed = worktree(&feature).await.unwrap().unwrap();
    assert_eq!(changed.untracked_files, 1);
    assert_ne!(changed.fingerprint, locked.fingerprint);
    assert_eq!(inspect().await.unwrap().fingerprint, before.fingerprint);
    fs::write(home.path("projects/shop/new"), "new").unwrap();
    let with_new_file = inspect().await.unwrap();
    assert_ne!(with_new_file.fingerprint, before.fingerprint);
    fs::create_dir(home.path("projects/shop/dist")).unwrap();
    fs::write(home.path("projects/shop/dist/bundle.js"), "bundle").unwrap();
    let with_new_cache = inspect().await.unwrap();
    assert_eq!(
        with_new_cache.untracked_files,
        with_new_file.untracked_files
    );
    assert_ne!(with_new_cache.fingerprint, with_new_file.fingerprint);
}

async fn git(cwd: &str, args: &[&str]) -> String {
    crate::process::run_git(cwd, args)
        .await
        .unwrap()
        .trim()
        .to_string()
}

async fn worktree_pair(home: &Sandbox) -> (CheckoutLocation, CheckoutLocation) {
    let main = home.path("main");
    let linked = home.path("linked");
    git(&home.path(""), &["init", "-q", "-b", "main", &main]).await;
    git(&main, &["config", "user.name", "Fixture"]).await;
    git(&main, &["config", "user.email", "fixture@example.com"]).await;
    git(&main, &["commit", "--allow-empty", "-m", "initial"]).await;
    git(&main, &["worktree", "add", "-b", "topic", &linked]).await;
    (
        crate::git::locate_checkout(&main).await.unwrap(),
        crate::git::locate_checkout(&linked).await.unwrap(),
    )
}

#[tokio::test]
async fn linked_checkout_reports_recoverable_branches_and_stashes_without_the_main_checkout() {
    use crate::actions::{Context, git_actions, stashes};
    use crate::protocol::{BranchAtCommit, StashAtCommit};
    let home = Sandbox::new();
    let (_, linked) = worktree_pair(&home).await;
    let context = Context {
        cancel: &Cancel::new(),
        output: &crate::output::ActionOutput::new(),
    };
    git(&linked.path, &["branch", "other"]).await;
    let sha = git(&linked.path, &["rev-parse", "other"]).await;
    fs::write(home.path("linked/work"), "untracked").unwrap();
    git(&linked.path, &["stash", "push", "-u"]).await;
    let stash = git(&linked.path, &["rev-parse", "refs/stash"]).await;
    git_actions::delete_branches(
        &linked,
        &[BranchAtCommit {
            name: "other".into(),
            sha: sha.clone(),
        }],
        &context,
    )
    .await
    .unwrap();
    stashes::drop_stashes(
        &linked,
        &[StashAtCommit {
            index: 0,
            sha: stash.clone(),
        }],
        &context,
    )
    .await
    .unwrap();
    let status = read_git_status(&linked).await.unwrap();
    assert_eq!(status.deleted_branches.total, 1);
    assert_eq!(status.dropped_stashes.total, 1);
    git_actions::restore_branch(&linked, &status.deleted_branches.items[0].r#ref, &context)
        .await
        .unwrap();
    stashes::restore_stash(&linked, &status.dropped_stashes.items[0].r#ref, &context)
        .await
        .unwrap();
    assert_eq!(git(&linked.path, &["rev-parse", "other"]).await, sha);
    assert_eq!(git(&linked.path, &["rev-parse", "refs/stash"]).await, stash);
    git(&linked.path, &["stash", "pop"]).await;
    assert_eq!(
        fs::read_to_string(home.path("linked/work")).unwrap(),
        "untracked"
    );
}

#[tokio::test]
async fn cleanup_requires_the_reviewed_branch_and_commit_and_keeps_its_work_recoverable() {
    use crate::actions::{Context, git_actions, worktree};
    use crate::protocol::{ActionOutcome, ActionResult, BranchAtCommit, SkipReason, skipped};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let context = Context {
        cancel: &Cancel::new(),
        output: &crate::output::ActionOutput::new(),
    };
    let inspect = || {
        inspect_worktree(
            &main.path,
            &main.common_directory,
            &linked.path,
            context.cancel,
        )
    };
    let original = inspect().await.unwrap().unwrap();
    let only_linked = crate::actions::archive::Folders {
        roots: vec![linked.path.clone()],
        archive_folder: None,
    };
    let refused = worktree::remove_worktree(
        &only_linked,
        &main,
        &linked.path,
        &original.fingerprint,
        false,
        None,
        &context,
    )
    .await;
    assert!(
        matches!(refused, Err(crate::process::GitError::Failed(message)) if message.contains("no checkout"))
    );
    let mut target = BranchAtCommit {
        name: "topic".into(),
        sha: git(&linked.path, &["rev-parse", "HEAD"]).await,
    };
    git(&linked.path, &["commit", "--allow-empty", "-m", "latest"]).await;
    let current = inspect().await.unwrap().unwrap();
    assert_ne!(original.fingerprint, current.fingerprint);
    let folders = crate::actions::archive::Folders {
        roots: vec![home.path("")],
        archive_folder: None,
    };
    let remove = async |fingerprint: &str, branch: &BranchAtCommit| {
        worktree::remove_worktree(
            &folders,
            &main,
            &linked.path,
            fingerprint,
            false,
            Some(branch),
            &context,
        )
        .await
        .unwrap()
    };
    assert_eq!(
        remove(&current.fingerprint, &target).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    target.sha = git(&linked.path, &["rev-parse", "HEAD"]).await;
    assert_eq!(current.sha.as_ref(), Some(&target.sha));
    git(&main.path, &["worktree", "lock", &linked.path]).await;
    assert_eq!(
        remove(&current.fingerprint, &target).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    git(&main.path, &["worktree", "unlock", &linked.path]).await;
    target.name = "main".into();
    assert_eq!(
        remove(&current.fingerprint, &target).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    target.name = "topic".into();
    fs::write(home.path("linked/work"), "keep").unwrap();
    assert_eq!(
        remove(&current.fingerprint, &target).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    assert_eq!(
        fs::read_to_string(home.path("linked/work")).unwrap(),
        "keep"
    );
    let dirty = inspect().await.unwrap().unwrap();
    assert!(matches!(
        remove(&dirty.fingerprint, &target).await,
        ActionOutcome::Succeeded {
            result: ActionResult::WorktreeRemoved {
                branch_deleted: true,
                stashed_files: 1,
                ..
            }
        }
    ));
    assert!(!std::path::Path::new(&linked.path).exists());
    assert!(
        crate::process::run_git(&main.path, &["rev-parse", "--verify", "refs/heads/topic"])
            .await
            .is_err()
    );
    let refreshed = crate::discovery::repository_checkouts(&main.common_directory, None)
        .await
        .unwrap();
    assert_eq!(refreshed, std::slice::from_ref(&main));
    let status = read_git_status(&main).await.unwrap();
    git_actions::restore_branch(&main, &status.deleted_branches.items[0].r#ref, &context)
        .await
        .unwrap();
    assert_eq!(git(&main.path, &["rev-parse", "topic"]).await, target.sha);
    git(&main.path, &["stash", "pop"]).await;
    assert_eq!(fs::read_to_string(home.path("main/work")).unwrap(), "keep");
}

#[tokio::test]
async fn inspecting_a_reused_path_leaves_the_other_clones_worktree_intact() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::rename(&linked.path, home.path("original")).unwrap();
    let other = home.path("other");
    git(&main.path, &["clone", "--local", &main.path, &other]).await;
    git(&other, &["worktree", "add", "-b", "second", &linked.path]).await;
    let before = crate::git::locate_checkout(&linked.path).await.unwrap();
    let result = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        &Cancel::new(),
    )
    .await;
    assert_eq!(
        crate::git::locate_checkout(&linked.path).await.unwrap(),
        before
    );
    assert!(
        matches!(result,Err(crate::process::GitError::Failed(message)) if message.contains("another repository"))
    );
}

#[tokio::test]
async fn recovery_cannot_rely_on_a_root_the_removal_would_delete() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let alias = home.path("linked/recovery");
    std::os::unix::fs::symlink(&main.path, &alias).unwrap();
    std::os::unix::fs::symlink(&linked.path, home.path("watch")).unwrap();
    std::os::unix::fs::symlink(&alias, home.path("indirect")).unwrap();
    for root in [alias, home.path("watch/recovery"), home.path("indirect")] {
        let roots = [linked.path.clone(), root];
        assert!(
            crate::discovery::recovery_checkout(&main, &linked.path, &roots, None)
                .await
                .is_err(),
            "{roots:?}"
        );
    }
}

#[tokio::test]
async fn removing_a_missing_worktree_keeps_its_detached_commits_in_trash() {
    remove_detached_worktree(true).await;
}

#[tokio::test]
async fn discarding_files_during_removal_keeps_detached_commits_as_a_branch() {
    remove_detached_worktree(false).await;
}

async fn remove_detached_worktree(missing: bool) {
    use crate::actions::{Context, archive::Folders, git_actions, worktree};
    use crate::protocol::{ActionOutcome, ActionResult};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&linked.path, &["switch", "--detach"]).await;
    git(
        &linked.path,
        &["commit", "--allow-empty", "-m", "only here"],
    )
    .await;
    let sha = git(&linked.path, &["rev-parse", "HEAD"]).await;
    if missing {
        fs::rename(&linked.path, home.path("unmounted")).unwrap();
    } else {
        git(&linked.path, &["tag", "last-ref"]).await;
        fs::write(
            home.path("main/.git/info/attributes"),
            "change filter=untag\n",
        )
        .unwrap();
        git(
            &linked.path,
            &[
                "config",
                "filter.untag.clean",
                "git update-ref -d refs/tags/last-ref && cat",
            ],
        )
        .await;
        fs::write(home.path("linked/change"), "dirty").unwrap();
    }
    let context = Context {
        cancel: &Cancel::new(),
        output: &crate::output::ActionOutput::new(),
    };
    let inspection = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        context.cancel,
    )
    .await
    .unwrap()
    .unwrap();
    let result = worktree::remove_worktree(
        &Folders {
            roots: vec![main.path.clone()],
            archive_folder: None,
        },
        &main,
        &linked.path,
        &inspection.fingerprint,
        !missing,
        None,
        &context,
    )
    .await
    .unwrap();
    let refs = git(
        &main.path,
        &["for-each-ref", "--contains", &sha, "--format=%(refname)"],
    )
    .await;
    assert!(
        refs.starts_with(crate::protocol::DELETED_BRANCH_PREFIX),
        "{refs:?}"
    );
    assert_eq!(inspection.unreachable_commits, u64::from(missing));
    assert!(matches!(
        result,
        ActionOutcome::Succeeded {
            result: ActionResult::WorktreeRemoved {
                saved_commits: 1,
                ..
            }
        }
    ));
    let status = read_git_status(&main).await.unwrap();
    let kept = &status.deleted_branches.items[0];
    git_actions::restore_branch(&main, &kept.r#ref, &context)
        .await
        .unwrap();
    assert_eq!(git(&main.path, &["rev-parse", &kept.name]).await, sha);
}

#[tokio::test]
async fn stash_accepts_a_relative_link_to_an_external_git_directory() {
    use crate::actions::{Context, git_actions};
    for prefix in ["..", "./.."] {
        let home = Sandbox::new();
        let (main, linked) = worktree_pair(&home).await;
        fs::write(
            home.path("linked/.git"),
            format!("gitdir: {prefix}/main/.git/worktrees/linked\n"),
        )
        .unwrap();
        fs::write(home.path("linked/change"), "dirty").unwrap();
        let context = Context {
            cancel: &Cancel::new(),
            output: &crate::output::ActionOutput::new(),
        };
        let trees = crate::git::read_linked_worktrees(&main.path, &main.common_directory)
            .await
            .unwrap();
        assert_eq!(trees[0].state, WorktreeState::Present);
        git_actions::stash_changes(&linked, &context).await.unwrap();
        assert_eq!(git(&main.path, &["show", "stash^3:change"]).await, "dirty");
        assert_eq!(git(&linked.path, &["status", "--porcelain"]).await, "");
    }
}

#[tokio::test]
async fn stash_keeps_the_files_git_follows_to_find_its_directories() {
    use crate::actions::{Context, git_actions};
    for pointer in [".git", "../main/.git/worktrees/linked/commondir"] {
        let home = Sandbox::new();
        let (_, linked) = worktree_pair(&home).await;
        let link = home.path(&format!("linked/{pointer}"));
        let backing = home.path("linked/backing");
        fs::rename(&link, &backing).unwrap();
        std::os::unix::fs::symlink(&backing, &link).unwrap();
        let before = git(&linked.path, &["rev-parse", "HEAD"]).await;
        let context = Context {
            cancel: &Cancel::new(),
            output: &crate::output::ActionOutput::new(),
        };
        let result = git_actions::stash_changes(&linked, &context).await;
        assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, before);
        assert!(result.is_err());
    }
}

#[tokio::test]
async fn removal_keeps_a_worktree_that_advances_while_stashing() {
    use crate::actions::{Context, archive::Folders, worktree};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&linked.path, &["switch", "--detach"]).await;
    git(
        &linked.path,
        &["commit", "--allow-empty", "-m", "meanwhile"],
    )
    .await;
    let advanced = git(&linked.path, &["rev-parse", "HEAD"]).await;
    git(&linked.path, &["switch", "--detach", "HEAD^"]).await;
    fs::write(
        home.path("main/.git/info/attributes"),
        "change filter=advance\n",
    )
    .unwrap();
    git(
        &linked.path,
        &[
            "config",
            "filter.advance.clean",
            &format!("git update-ref HEAD {advanced} && cat"),
        ],
    )
    .await;
    fs::write(home.path("linked/change"), "dirty").unwrap();
    let context = Context {
        cancel: &Cancel::new(),
        output: &crate::output::ActionOutput::new(),
    };
    let inspection = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        context.cancel,
    )
    .await
    .unwrap()
    .unwrap();
    assert_ne!(inspection.sha.as_deref(), Some(advanced.as_str()));
    let result = worktree::remove_worktree(
        &Folders {
            roots: vec![main.path.clone()],
            archive_folder: None,
        },
        &main,
        &linked.path,
        &inspection.fingerprint,
        false,
        None,
        &context,
    )
    .await
    .unwrap();
    assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, advanced);
    assert_eq!(
        git(&linked.path, &["show", "stash^3:change"]).await,
        "dirty"
    );
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn a_missing_worktree_on_an_unborn_branch_has_no_commits_to_save() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&linked.path, &["switch", "--orphan", "empty"]).await;
    fs::rename(&linked.path, home.path("unmounted")).unwrap();
    let inspection = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        &Cancel::new(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(inspection.branch.as_deref(), Some("empty"));
    assert_eq!(inspection.unreachable_commits, 0);
    assert!(inspection.sha.is_none());
}

#[tokio::test]
async fn cleanup_cannot_unlink_the_survivors_git_directory() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let shared = home.path("shared");
    git(&main.path, &["init", "--separate-git-dir", &shared]).await;
    let alias = home.path("linked/alias");
    std::os::unix::fs::symlink(&shared, &alias).unwrap();
    fs::write(home.path("main/.git"), format!("gitdir: {alias}\n")).unwrap();
    let current = crate::git::locate_checkout(&main.path).await.unwrap();
    assert!(
        crate::discovery::recovery_checkout(&current, &linked.path, &[home.path("")], None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn stash_must_keep_git_links_and_worktree_metadata() {
    use crate::actions::{Context, git_actions};
    for symlink in [true, false] {
        let home = Sandbox::new();
        let (main, linked) = worktree_pair(&home).await;
        let admin = home.path("linked/admin");
        if symlink {
            std::os::unix::fs::symlink(&linked.git_directory, &admin).unwrap();
        } else {
            fs::rename(&linked.git_directory, &admin).unwrap();
            fs::write(home.path("linked/admin/commondir"), &main.common_directory).unwrap();
        }
        fs::write(home.path("linked/.git"), "gitdir: admin\n").unwrap();
        let before = git(&linked.path, &["rev-parse", "HEAD"]).await;
        let context = Context {
            cancel: &Cancel::new(),
            output: &crate::output::ActionOutput::new(),
        };
        let result = git_actions::stash_changes(&linked, &context).await;
        assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, before);
        assert!(
            matches!(result, Err(crate::process::GitError::Failed(message)) if message.contains("Git directory"))
        );
    }
}

#[tokio::test]
async fn a_missing_worktree_with_unreadable_head_cannot_be_removed() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::rename(&linked.path, home.path("unmounted")).unwrap();
    fs::rename(
        home.path("main/.git/worktrees/linked/HEAD"),
        home.path("lost-head"),
    )
    .unwrap();
    let result = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        &Cancel::new(),
    )
    .await;
    assert!(
        matches!(result, Err(crate::process::GitError::Failed(message)) if message.contains("HEAD"))
    );
}

#[tokio::test]
async fn stash_and_discard_cannot_clean_away_a_separate_git_directory() {
    use crate::actions::{Context, git_actions};
    for discard in [false, true] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let sha = git(&main.path, &["rev-parse", "HEAD"]).await;
        git(
            &main.path,
            &["init", "--separate-git-dir", &home.path("main/gitdata")],
        )
        .await;
        let context = Context {
            cancel: &Cancel::new(),
            output: &crate::output::ActionOutput::new(),
        };
        let result = if discard {
            git_actions::discard_changes(&main, &context).await
        } else {
            git_actions::stash_changes(&main, &context).await
        };
        assert_eq!(git(&main.path, &["rev-parse", "HEAD"]).await, sha);
        assert!(
            matches!(result, Err(crate::process::GitError::Failed(message)) if message.contains("Git directory"))
        );
    }
}

#[tokio::test]
async fn recovery_requires_the_shared_git_directory_to_survive() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let shared = home.path("linked/shared");
    git(&main.path, &["init", "--separate-git-dir", &shared]).await;
    let current = crate::git::locate_checkout(&main.path).await.unwrap();
    assert_eq!(current.common_directory, shared);
    assert!(
        crate::discovery::recovery_checkout(&current, &linked.path, &[home.path("")], None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn pull_checks_the_live_repository_before_fetching() {
    use crate::actions::{Context, git_actions::pull_checkout};
    use crate::protocol::{ActionOutcome, ActionResult};
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    fs::write(home.path("main/tracked"), "clean").unwrap();
    git(&source.path, &["add", "tracked"]).await;
    git(&source.path, &["commit", "-m", "tracked"]).await;
    let path = home.path("checkout");
    git(&home.path(""), &["clone", &source.path, &path]).await;
    git(
        &path,
        &["remote", "set-url", "origin", "https://example.com/old.git"],
    )
    .await;
    let scanned = crate::git::locate_checkout(&path).await.unwrap();
    let before = git(&path, &["rev-parse", "HEAD"]).await;
    git(&path, &["config", "protocol.https.allow", "never"]).await;
    fs::write(
        home.path("checkout/.git/info/attributes"),
        "tracked filter=repoint\n",
    )
    .unwrap();
    git(
        &path,
        &[
            "config",
            "filter.repoint.clean",
            "git remote set-url origin ../main && printf clean",
        ],
    )
    .await;
    fs::write(home.path("checkout/tracked"), "dirty").unwrap();
    fs::File::open(home.path("checkout/tracked"))
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH)
        .unwrap();
    git(&source.path, &["commit", "--allow-empty", "-m", "next"]).await;
    let context = Context {
        cancel: &Cancel::new(),
        output: &crate::output::ActionOutput::new(),
    };
    for identity in [&scanned.identity, &source.identity] {
        let checkout = crate::git::locate_checkout(&path).await.unwrap();
        assert_eq!(&checkout.identity, identity);
        let result = pull_checkout(&checkout, &scanned.identity.key(), &context)
            .await
            .unwrap();
        assert_eq!(
            git(&path, &["config", "remote.origin.url"]).await,
            "../main"
        );
        assert_eq!(git(&path, &["rev-parse", "@{upstream}"]).await, before);
        assert_eq!(git(&path, &["rev-parse", "HEAD"]).await, before);
        assert!(matches!(
            result,
            ActionOutcome::Skipped {
                reason: crate::protocol::SkipReason::ChangedSinceInspection
            }
        ));
    }
    let current = crate::git::locate_checkout(&path).await.unwrap();
    assert!(matches!(
        pull_checkout(&current, &current.identity.key(), &context)
            .await
            .unwrap(),
        ActionOutcome::Succeeded {
            result: ActionResult::FastForwarded { .. }
        }
    ));
}

#[tokio::test]
async fn recovery_uses_the_main_checkout_when_git_metadata_is_elsewhere() {
    let home = Sandbox::new();
    let main = home.path("project");
    let admin = home.path("admin");
    let linked = home.path("linked");
    git(
        &home.path(""),
        &["init", "--separate-git-dir", &admin, "-b", "main", &main],
    )
    .await;
    git(
        &main,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "initial",
        ],
    )
    .await;
    git(&main, &["worktree", "add", "-b", "topic", &linked]).await;
    let roots = [home.path("")];
    let found = crate::discovery::discover_checkouts(&roots, None).await;
    let known = found
        .locations
        .iter()
        .find(|location| location.path == main)
        .unwrap();
    assert_eq!(
        crate::discovery::recovery_checkout(known, &linked, &roots, None)
            .await
            .unwrap()
            .path,
        main
    );
    let other = home.path("other");
    git(&main, &["worktree", "add", "-b", "other", &other]).await;
    git(&main, &["worktree", "remove", &linked]).await;
    git(
        &main,
        &["update-ref", "refs/fleetfrog/deleted/123/topic", "topic"],
    )
    .await;
    git(&main, &["branch", "-D", "topic"]).await;
    let refreshed = crate::discovery::repository_checkouts(&main, None)
        .await
        .unwrap();
    assert_eq!(refreshed.len(), 2);
    for checkout in refreshed {
        let clone = match &checkout.worktree {
            Worktree::Main => &checkout.path,
            Worktree::Linked { main_path } => main_path,
        };
        assert_eq!(clone, &main);
        let git = read_git_status(&checkout).await.unwrap();
        assert_eq!(git.deleted_branches.items[0].name, "topic");
    }
}

#[tokio::test]
async fn cleanup_needs_a_discoverable_survivor_even_when_the_main_checkout_is_bare() {
    use crate::actions::{Context, archive::Folders, git_actions, worktree};
    use crate::discovery::{discover_checkouts, recovery_checkout};
    use crate::protocol::{ActionOutcome, ActionResult, BranchAtCommit};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let bare = home.path("outside.git");
    let root = home.path("watched");
    let first = home.path("watched/first");
    let last = home.path("watched/last");
    git(&main.path, &["clone", "--bare", &main.path, &bare]).await;
    git(&bare, &["worktree", "add", &first, "topic"]).await;
    git(&bare, &["worktree", "add", &last, "main"]).await;
    let folders = Folders {
        roots: vec![root],
        archive_folder: None,
    };
    let cancel = Cancel::new();
    let context = Context {
        cancel: &cancel,
        output: &crate::output::ActionOutput::new(),
    };
    let repository = crate::git::locate_checkout(&last).await.unwrap();
    let inspect = async |path: &str| {
        let anchor = recovery_checkout(&repository, path, &folders.roots, None)
            .await
            .unwrap();
        inspect_worktree(&anchor.path, &bare, path, &cancel)
            .await
            .unwrap()
            .unwrap()
    };
    let before = inspect(&first).await;
    let other = inspect(&last).await;
    let branch = BranchAtCommit {
        name: "topic".into(),
        sha: before.sha.unwrap(),
    };
    assert!(matches!(
        worktree::remove_worktree(
            &folders,
            &repository,
            &first,
            &before.fingerprint,
            false,
            Some(&branch),
            &context
        )
        .await
        .unwrap(),
        ActionOutcome::Succeeded {
            result: ActionResult::WorktreeRemoved {
                branch_deleted: true,
                ..
            }
        }
    ));
    assert!(
        recovery_checkout(&repository, &last, &folders.roots, None)
            .await
            .is_err()
    );
    let refused = worktree::remove_worktree(
        &folders,
        &repository,
        &last,
        &other.fingerprint,
        false,
        None,
        &context,
    )
    .await;
    assert!(
        matches!(refused, Err(crate::process::GitError::Failed(message)) if message.contains("no checkout"))
    );
    let found = discover_checkouts(&folders.roots, None).await;
    assert_eq!(found.locations.len(), 1);
    let remaining = &found.locations[0];
    assert_eq!(remaining.path, last);
    assert_eq!(
        remaining.worktree,
        Worktree::Linked {
            main_path: bare.clone()
        }
    );
    let status = read_git_status(remaining).await.unwrap();
    git_actions::restore_branch(remaining, &status.deleted_branches.items[0].r#ref, &context)
        .await
        .unwrap();
    assert_eq!(git(&last, &["rev-parse", "topic"]).await, branch.sha);
}
