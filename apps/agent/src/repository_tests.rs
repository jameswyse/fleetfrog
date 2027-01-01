use std::fs;
use std::process::Command;

use tokio::sync::OnceCell;

use crate::actions::archive::Folders;
use crate::cancel::Cancel;
use crate::checkout_disks::Mounts;
use crate::discovery::{LocalFolders, find_unknown_checkouts};
use crate::git::{CheckoutLocation, locate_checkout, read_git_status, read_worktree_status};
use crate::inspect::{Fetch, inspect_checkout, inspect_worktree};
use crate::process::GitError;
use crate::protocol::{
    ActionOutcome, Head, Operation, Placement, Upstream, Worktree, WorktreeState,
};
use crate::test_support::{Sandbox, context, git, worktree_pair};
use crate::time::Utc;

#[tokio::test]
async fn file_edit_times_come_from_the_listed_paths_in_each_worktree() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::create_dir(home.path("linked/new")).unwrap();
    fs::write(home.path("linked/new/note"), "ignored by the time probe").unwrap();
    let scan = async |tree| {
        read_worktree_status(tree, &OnceCell::new())
            .await
            .unwrap()
            .last_edited_at
    };
    assert_eq!(scan(&linked).await, None);
    let edit = |name: &str, seconds: u64| {
        let path = format!("{}/{name}", linked.path);
        let file = fs::File::create(path).unwrap();
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds))
            .unwrap();
    };
    edit("staged", 100);
    git(&linked.path, &["add", "staged"]).await;
    edit("notes", 200);
    let edited = scan(&linked).await;
    assert_eq!(edited, Some(Utc::from_millis(200_000)));
    edit("staged", 300);
    let updated = scan(&linked).await;
    assert_eq!(updated, Some(Utc::from_millis(300_000)));
    assert_eq!(scan(&main).await, None);
}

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

    let found = crate::discovery::discover_checkouts(&[root], Some(&archive))
        .await
        .locations;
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
    assert_eq!(
        detached.head,
        Head::Detached {
            unpushed_commits: 0
        }
    );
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
    check_shared_refs(&[shop, feature, at("projects/shop-detached")]).await;
    assert_eq!(linked.deleted_branches.total, 2);
    check_diverged_branch(shop).await;
    check_inspections(shop, &home).await;
}

async fn check_shared_refs(worktrees: &[&CheckoutLocation]) {
    let repository = OnceCell::new();

    for location in worktrees {
        let mut scanned = read_worktree_status(location, &repository).await.unwrap();
        let preflight = read_git_status(location).await.unwrap();
        assert_eq!(preflight.last_edited_at, None);
        scanned.last_edited_at = None;
        assert_eq!(scanned, preflight, "{}", location.path);
    }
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
    assert_eq!(status.last_commit.as_ref().unwrap().subject, "Local only");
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
    for stash in &status.stashes.items {
        let date = git(
            &shop.path,
            &["show", "-s", "--format=%cI", stash.sha.as_deref().unwrap()],
        )
        .await;
        assert_eq!(stash.created_at.unwrap(), Utc::parse(&date).unwrap());
    }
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

#[tokio::test]
async fn linked_checkout_reports_recoverable_branches_and_stashes_without_the_main_checkout() {
    use crate::actions::{git_actions, stashes};
    use crate::protocol::{BranchAtCommit, StashAtCommit};
    let home = Sandbox::new();
    let (_, linked) = worktree_pair(&home).await;
    let context = context();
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
async fn branches_with_similar_names_keep_their_own_settings_through_the_trash() {
    use crate::actions::git_actions;
    use crate::protocol::BranchAtCommit;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let context = context();
    let names = ["fix/lid", "fix/lid.v2", "fix/lid]v2"];
    for name in names {
        git(&main.path, &["branch", "--track", name, "main"]).await;
        let rebase = format!("branch.{name}.rebase");
        git(&main.path, &["config", &rebase, "true"]).await;
    }
    let settings = || async {
        let listed = git(&main.path, &["config", "--local", "--list"]).await;
        let mut settings: Vec<String> = listed.lines().map(String::from).collect();
        settings.sort();
        settings
    };
    let restore = async |name: &str| {
        let deleted = deleted_ref(&main, name).await;
        git_actions::restore_branch(&main, &deleted, &context).await
    };
    let before = settings().await;
    let sha = git(&main.path, &["rev-parse", "main"]).await;
    let branches = names.map(|name| BranchAtCommit {
        name: name.into(),
        sha: sha.clone(),
    });
    git_actions::delete_branches(&main, &branches, &context)
        .await
        .unwrap();
    assert!(
        !settings()
            .await
            .iter()
            .any(|line| line.starts_with("branch.fix/"))
    );

    let purged = deleted_ref(&main, "fix/lid").await;
    git_actions::purge_branch(&main, &purged, &context)
        .await
        .unwrap();
    restore("fix/lid]v2").await.unwrap();

    let lock = home.path("main/.git/config.lock");
    fs::write(&lock, "").unwrap();
    assert!(restore("fix/lid.v2").await.is_err());
    fs::remove_file(&lock).unwrap();

    git(&main.path, &["branch", "fix/lid.v2/in-the-way"]).await;
    assert!(restore("fix/lid.v2").await.is_err());
    git(&main.path, &["branch", "-D", "fix/lid.v2/in-the-way"]).await;
    git(&main.path, &["config", "branch.fix/lid.v2.rebase", "false"]).await;
    restore("fix/lid.v2").await.unwrap();

    let purged = ["remote", "merge", "rebase"].map(|key| format!("branch.fix/lid.{key}="));
    let kept: Vec<String> = before
        .into_iter()
        .filter(|line| !purged.iter().any(|setting| line.starts_with(setting)))
        .collect();
    assert_eq!(settings().await, kept);
}

#[tokio::test]
async fn a_branch_keeps_settings_that_are_too_long_to_copy() {
    use crate::actions::git_actions;
    use crate::protocol::BranchAtCommit;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let context = context();
    git(&main.path, &["branch", "--track", "fix/lid", "main"]).await;
    let config = home.path("main/.git/config");
    let longer_than_an_argument = "x".repeat(2 * 1024 * 1024);
    let described = format!(
        "{}[branch \"fix/lid\"]\n\tdescription = {longer_than_an_argument}\n\trebase = true\n",
        fs::read_to_string(&config).unwrap()
    );
    fs::write(&config, described).unwrap();
    let settings = || git(&main.path, &["config", "--local", "--list"]);
    let before = settings().await;
    let branch = BranchAtCommit {
        name: "fix/lid".into(),
        sha: git(&main.path, &["rev-parse", "main"]).await,
    };
    git_actions::delete_branches(&main, &[branch], &context)
        .await
        .unwrap();
    let deleted = deleted_ref(&main, "fix/lid").await;
    git_actions::restore_branch(&main, &deleted, &context)
        .await
        .unwrap();
    assert!(settings().await == before);
}

async fn deleted_ref(location: &CheckoutLocation, name: &str) -> String {
    let status = read_git_status(location).await.unwrap();

    status
        .deleted_branches
        .items
        .iter()
        .find(|branch| branch.r#ref.ends_with(&format!("/{name}")))
        .unwrap()
        .r#ref
        .clone()
}

#[tokio::test]
async fn branch_cleanup_leaves_a_branch_checked_out_in_another_worktree() {
    use crate::actions::git_actions;
    use crate::protocol::{BranchAtCommit, SkipReason, skipped};

    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let branch = BranchAtCommit {
        name: "topic".into(),
        sha: git(&linked.path, &["rev-parse", "HEAD"]).await,
    };
    let result = git_actions::delete_branches(&main, std::slice::from_ref(&branch), &context())
        .await
        .unwrap();
    assert_eq!(
        result,
        skipped(SkipReason::BranchCheckedOut {
            branch: "topic".into()
        })
    );
    assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, branch.sha);
}

#[tokio::test]
async fn cleanup_requires_the_reviewed_branch_and_commit_and_keeps_its_work_recoverable() {
    use crate::actions::{git_actions, worktree};
    use crate::protocol::{ActionOutcome, ActionResult, BranchAtCommit, SkipReason, skipped};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let context = context();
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
    let main = reused_worktree(&home).await;
    let path = home.path("linked");
    let before = crate::git::locate_checkout(&path).await.unwrap();
    let result = inspect_worktree(&main.path, &main.common_directory, &path, &Cancel::new()).await;
    assert_eq!(crate::git::locate_checkout(&path).await.unwrap(), before);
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
    use crate::actions::{archive::Folders, git_actions, worktree};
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
    let context = context();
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
    use crate::actions::git_actions;
    for prefix in ["..", "./.."] {
        let home = Sandbox::new();
        let (main, linked) = worktree_pair(&home).await;
        fs::write(
            home.path("linked/.git"),
            format!("gitdir: {prefix}/main/.git/worktrees/linked\n"),
        )
        .unwrap();
        fs::write(home.path("linked/change"), "dirty").unwrap();
        let context = context();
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
    use crate::actions::git_actions;
    for pointer in [".git", "../main/.git/worktrees/linked/commondir"] {
        let home = Sandbox::new();
        let (_, linked) = worktree_pair(&home).await;
        let link = home.path(&format!("linked/{pointer}"));
        let backing = home.path("linked/backing");
        fs::rename(&link, &backing).unwrap();
        std::os::unix::fs::symlink(&backing, &link).unwrap();
        let before = git(&linked.path, &["rev-parse", "HEAD"]).await;
        let context = context();
        let result = git_actions::stash_changes(&linked, &context).await;
        assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, before);
        assert!(result.is_err());
    }
}

#[tokio::test]
async fn removal_keeps_a_worktree_that_advances_while_stashing() {
    use crate::actions::{archive::Folders, worktree};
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
    let context = context();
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
    use crate::actions::git_actions;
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
        let context = context();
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
    use crate::actions::git_actions;
    for discard in [false, true] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let sha = git(&main.path, &["rev-parse", "HEAD"]).await;
        git(
            &main.path,
            &["init", "--separate-git-dir", &home.path("main/gitdata")],
        )
        .await;
        let context = context();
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
    use crate::actions::git_actions::pull_checkout;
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
    let context = context();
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
        guard: None,
        cleanup: None,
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

async fn reused_worktree(home: &Sandbox) -> CheckoutLocation {
    let (main, linked) = worktree_pair(home).await;
    fs::rename(&linked.path, home.path("original")).unwrap();
    let other = home.path("other");
    git(&main.path, &["clone", "--local", &main.path, &other]).await;
    git(&other, &["worktree", "add", "-b", "second", &linked.path]).await;
    fs::write(home.path("linked/precious"), "uncommitted").unwrap();
    main
}

#[tokio::test]
async fn deleting_a_checkout_preserves_a_reused_worktree() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let main = reused_worktree(&home).await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let outcome = trash::delete_checkout(
        &main,
        &inspection.fingerprint,
        true,
        Fetch::NotAllowed,
        &context,
    )
    .await
    .unwrap();
    assert!(matches!(
        outcome,
        crate::protocol::ActionOutcome::Succeeded { .. }
    ));
    assert!(!std::path::Path::new(&main.path).exists());
    assert_eq!(
        fs::read_to_string(home.path("linked/precious")).unwrap(),
        "uncommitted"
    );
    assert_eq!(
        git(&home.path("linked"), &["branch", "--show-current"]).await,
        "second"
    );
}

#[tokio::test]
async fn trashing_a_checkout_skips_a_reused_worktree() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let main = reused_worktree(&home).await;
    let own = home.path("own");
    git(&main.path, &["worktree", "add", "-b", "mine", &own]).await;
    let pointer = home.path("linked/.git");
    let before = fs::read_to_string(&pointer).unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let outcome = trash::trash_checkout(
        &main,
        &inspection.fingerprint,
        false,
        &home.path("trash"),
        &context,
    )
    .await
    .unwrap();
    assert!(matches!(
        outcome,
        crate::protocol::ActionOutcome::Succeeded { .. }
    ));
    assert_eq!(fs::read_to_string(pointer).unwrap(), before);
    assert!(!std::path::Path::new(&own).exists());
    let item = crate::store::list_trash(&home.path("trash"))
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(
        git(
            &item.worktrees[0].trashed_path,
            &["branch", "--show-current"]
        )
        .await,
        "mine"
    );
}

#[tokio::test]
async fn inspecting_a_reused_path_with_a_broken_owner_preserves_its_link() {
    let home = Sandbox::new();
    let main = reused_worktree(&home).await;
    fs::rename(home.path("other"), home.path("elsewhere")).unwrap();
    let pointer = home.path("linked/.git");
    let before = fs::read_to_string(&pointer).unwrap();
    let result = inspect_worktree(
        &main.path,
        &main.common_directory,
        &home.path("linked"),
        &Cancel::new(),
    )
    .await;
    assert_eq!(fs::read_to_string(pointer).unwrap(), before);
    assert!(result.is_err());
}

#[tokio::test]
async fn removing_a_worktree_preserves_an_ignored_nested_worktree() {
    use crate::actions::{archive::Folders, worktree};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "vendor/\n").unwrap();
    let inner = home.path("linked/vendor/inner");
    git(&main.path, &["worktree", "add", "-b", "inner", &inner]).await;
    let file = home.path("linked/vendor/inner/precious");
    fs::write(&file, "uncommitted").unwrap();
    let context = context();
    let inspection = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        context.cancel,
    )
    .await
    .unwrap()
    .unwrap();
    let folders = Folders {
        roots: vec![home.path("")],
        archive_folder: None,
    };
    let result = worktree::remove_worktree(
        &folders,
        &main,
        &linked.path,
        &inspection.fingerprint,
        false,
        None,
        &context,
    )
    .await
    .unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), "uncommitted");
    assert_eq!(inspection.nested_repository, Some(inner));
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn deleting_a_checkout_preserves_an_ignored_clone() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "vendor/\n").unwrap();
    let inner = home.path("main/vendor/inner");
    git(&main.path, &["clone", "--local", &main.path, &inner]).await;
    let file = home.path("main/vendor/inner/precious");
    fs::write(&file, "uncommitted").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let result = trash::delete_checkout(
        &main,
        &inspection.fingerprint,
        true,
        Fetch::NotAllowed,
        &context,
    )
    .await
    .unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), "uncommitted");
    assert!(inspection.deletion_problem.unwrap().contains(&inner));
    assert!(std::path::Path::new(&linked.path).exists());
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn checkout_inspection_counts_only_worktrees_that_move() {
    let home = Sandbox::new();
    let main = reused_worktree(&home).await;
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, &Cancel::new())
        .await
        .unwrap();
    assert_eq!(inspection.linked_worktrees, 0);
    assert_eq!(inspection.broken_worktrees, 1);
}

#[tokio::test]
async fn trash_restores_ignored_build_files_when_cache_removal_is_declined() {
    use crate::actions::trash;

    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "build/\n").unwrap();
    fs::create_dir(home.path("main/build")).unwrap();
    let file = home.path("main/build/output");
    fs::write(&file, "keep").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    trash::restore_checkout(&trash, &item.id, &context)
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), "keep");
}

#[tokio::test]
async fn trash_keeps_a_clone_in_a_cache_even_when_emptying_the_trash() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "node_modules/\n").unwrap();
    git(
        &main.path,
        &[
            "clone",
            "--local",
            &main.path,
            &home.path("main/node_modules/inner"),
        ],
    )
    .await;
    fs::write(home.path("main/node_modules/inner/precious"), "uncommitted").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, true, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let path = crate::store::item_checkout_path(&trash, &item.id);
    let file = format!("{path}/node_modules/inner/precious");
    assert_eq!(fs::read_to_string(&file).unwrap(), "uncommitted");
    let result = trash::purge_checkout(&trash, &trash, &item.id, &context)
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), "uncommitted");
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn deletion_requires_the_reviewed_worktree_list() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    git(
        &main.path,
        &["worktree", "add", "--detach", &home.path("new")],
    )
    .await;
    fs::write(home.path("new/notes"), "unsaved").unwrap();
    let result = trash::delete_checkout(
        &main,
        &inspection.fingerprint,
        true,
        Fetch::NotAllowed,
        &context,
    )
    .await
    .unwrap();
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Skipped {
            reason: crate::protocol::SkipReason::ChangedSinceInspection
        }
    ));
    assert_eq!(
        fs::read_to_string(home.path("new/notes")).unwrap(),
        "unsaved"
    );
}

#[tokio::test]
async fn a_broken_worktree_inside_a_linked_folder_blocks_checkout_cleanup() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    git(
        &main.path,
        &["worktree", "add", "-b", "inner", &home.path("linked/inner")],
    )
    .await;
    fs::rename(home.path("linked/inner/.git"), home.path("pointer")).unwrap();
    fs::write(home.path("linked/inner/notes"), "unsaved").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel).await;
    if let Ok(inspection) = &inspection {
        trash::delete_checkout(
            &main,
            &inspection.fingerprint,
            true,
            Fetch::NotAllowed,
            &context,
        )
        .await
        .unwrap();
    }
    assert_eq!(
        fs::read_to_string(home.path("linked/inner/notes")).unwrap(),
        "unsaved"
    );
    let Err(GitError::Failed(message)) = inspection else {
        panic!("the inspection should fail");
    };
    assert!(message.contains("linked/inner"));
}

#[tokio::test]
async fn removal_keeps_a_repository_created_during_the_stash() {
    use crate::actions::{archive::Folders, worktree};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::write(
        home.path("main/.git/info/attributes"),
        "change filter=create\n",
    )
    .unwrap();
    fs::write(home.path("main/.git/info/exclude"), "vendor/\n").unwrap();
    git(
        &linked.path,
        &[
            "config",
            "filter.create.clean",
            "mkdir -p vendor/inner/.git && echo created > vendor/inner/notes && cat",
        ],
    )
    .await;
    fs::write(home.path("linked/change"), "dirty").unwrap();
    let context = context();
    let inspection = inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        context.cancel,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(inspection.nested_repository, None);
    let folders = Folders {
        roots: vec![main.path.clone()],
        archive_folder: None,
    };
    let result = worktree::remove_worktree(
        &folders,
        &main,
        &linked.path,
        &inspection.fingerprint,
        false,
        None,
        &context,
    )
    .await
    .unwrap();
    assert!(std::path::Path::new(&home.path("linked/vendor/inner/.git")).is_dir());
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn a_changed_worktree_link_stops_a_planned_move() {
    use crate::actions::moves;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let planned = moves::plan_checkout_move(
        &main.path,
        &main.common_directory,
        &home.path("archive"),
        |_| Some(home.path("topic")),
        moves::WhenTaken::Refuse,
    )
    .await
    .unwrap()
    .unwrap();
    fs::rename(&linked.path, home.path("original")).unwrap();
    git(&main.path, &["clone", "--local", &main.path, &linked.path]).await;
    let context = context();
    assert!(
        moves::perform_checkout_move(&planned, &context)
            .await
            .is_err()
    );
    assert!(std::path::Path::new(&home.path("linked/.git")).is_dir());
    assert!(std::path::Path::new(&main.path).exists());
}

#[tokio::test]
async fn purge_and_restore_refuse_a_replacement_in_a_trashed_worktree_folder() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let path = &item.worktrees[0].trashed_path;
    fs::rename(path, home.path("rescued")).unwrap();
    git(&home.path(""), &["init", "-q", path]).await;
    for result in [
        trash::purge_checkout(&trash, &trash, &item.id, &context)
            .await
            .unwrap(),
        trash::restore_checkout(&trash, &item.id, &context)
            .await
            .unwrap(),
    ] {
        assert!(matches!(
            result,
            crate::protocol::ActionOutcome::Failed { .. }
        ));
    }
    assert!(std::path::Path::new(path).is_dir());
    assert!(crate::store::read_trash_item(&trash, &item.id).is_some());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn permanent_deletion_protects_a_bare_clone_under_a_non_utf8_path() {
    use crate::actions::trash;
    use std::os::unix::ffi::OsStrExt;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let clone = home.path("main/vendor/bare");
    git(
        &main.path,
        &["clone", "--bare", "--local", &main.path, &clone],
    )
    .await;
    let folder = std::path::Path::new(&main.path).join(std::ffi::OsStr::from_bytes(b"vendor-\xff"));
    fs::rename(home.path("main/vendor"), &folder).unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let result = trash::delete_checkout(
        &main,
        &inspection.fingerprint,
        true,
        Fetch::NotAllowed,
        &context,
    )
    .await
    .unwrap();
    assert!(folder.join("bare/HEAD").is_file(), "{result:?}");
    assert!(inspection.deletion_problem.unwrap().contains("bare"));
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
}

#[tokio::test]
async fn a_nested_bare_clone_does_not_prevent_removing_an_unrelated_cache() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(
        home.path("main/.git/info/exclude"),
        "node_modules/\nvendor/\n",
    )
    .unwrap();
    fs::create_dir(home.path("main/node_modules")).unwrap();
    fs::write(home.path("main/node_modules/cache"), "cache").unwrap();
    let bare = home.path("main/vendor/bare");
    git(
        &main.path,
        &["clone", "--bare", "--local", &main.path, &bare],
    )
    .await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    assert!(inspection.deletion_problem.unwrap().contains(&bare));
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, true, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let path = crate::store::item_checkout_path(&trash, &item.id);
    assert!(!std::path::Path::new(&path).join("node_modules").exists());
    assert!(
        std::path::Path::new(&path)
            .join("vendor/bare/HEAD")
            .exists()
    );
}

#[tokio::test]
async fn symlinked_worktree_links_stop_a_move_before_any_rename() {
    use crate::actions::moves;
    for file in ["linked/.git", "main/.git/worktrees/linked/gitdir"] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let link = home.path(file);
        fs::rename(&link, home.path("pointer")).unwrap();
        std::os::unix::fs::symlink(home.path("pointer"), &link).unwrap();
        let planned = moves::plan_checkout_move(
            &main.path,
            &main.common_directory,
            &home.path("archive"),
            |_| Some(home.path("topic")),
            moves::WhenTaken::Refuse,
        )
        .await
        .unwrap();
        assert!(planned.is_err(), "{file}");
    }
}

#[tokio::test]
async fn a_nested_linked_worktree_travels_with_its_parent() {
    use crate::actions::moves;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let inner = home.path("linked/vendor/inner");
    git(&main.path, &["worktree", "add", "-b", "inner", &inner]).await;
    let plan = moves::plan_checkout_move(
        &main.path,
        &main.common_directory,
        &home.path("archive/main"),
        |tree| {
            Some(home.path(&format!(
                "archive/{}",
                crate::paths::relative(&home.path(""), tree)
            )))
        },
        moves::WhenTaken::Refuse,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(plan.separate.len(), 1);
    assert_eq!(plan.separate[0].from, linked.path);
    let context = context();
    moves::perform_checkout_move(&plan, &context).await.unwrap();
    assert_eq!(
        git(
            &home.path("archive/linked/vendor/inner"),
            &["branch", "--show-current"]
        )
        .await,
        "inner"
    );
}

#[tokio::test]
async fn an_incomplete_walk_still_allows_a_reversible_trash_move() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(
        home.path("main/.git/info/exclude"),
        "data/\nnode_modules/\n",
    )
    .unwrap();
    fs::create_dir(home.path("main/node_modules")).unwrap();
    fs::write(home.path("main/node_modules/cache"), "cache").unwrap();
    let data = home.path("main/data");
    fs::create_dir(&data).unwrap();
    fs::write(home.path("main/data/file"), "keep").unwrap();
    fs::set_permissions(&data, fs::Permissions::from_mode(0o000)).unwrap();
    let result = inspect_checkout(&main, Fetch::NotAllowed, &Cancel::new()).await;
    let unreadable = fs::read_dir(&data).is_err();
    let inspection = result.unwrap();
    assert_eq!(inspection.linked_worktrees, 1);
    if unreadable {
        assert!(inspection.deletion_problem.is_some());
        assert!(inspection.caches.is_empty());
    }
    let trash = home.path("trash");
    let context = context();
    let outcome = crate::actions::trash::trash_checkout(
        &main,
        &inspection.fingerprint,
        false,
        &trash,
        &context,
    )
    .await
    .unwrap();
    assert!(
        matches!(outcome, crate::protocol::ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let path = crate::store::item_checkout_path(&trash, &item.id);
    fs::set_permissions(format!("{path}/data"), fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        fs::read_to_string(format!("{path}/data/file")).unwrap(),
        "keep"
    );
    assert!(
        std::path::Path::new(&path)
            .join("node_modules/cache")
            .exists()
    );
}

#[tokio::test]
async fn trash_preserves_a_cache_that_grew_after_approval() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "build/\n").unwrap();
    fs::create_dir(home.path("main/build")).unwrap();
    fs::write(home.path("main/build/cache"), "cache").unwrap();
    let context = context();
    let inspect = || inspect_checkout(&main, Fetch::NotAllowed, context.cancel);
    let inspection = inspect().await.unwrap();
    let cache = home.path("main/build/extra");
    fs::write(&cache, vec![1; 1024 * 1024]).unwrap();
    let run = |fingerprint: String| {
        let location = &main;
        let context = &context;
        let trash = home.path("trash");
        async move {
            trash::trash_checkout(location, &fingerprint, true, &trash, context)
                .await
                .unwrap()
        }
    };
    let result = run(inspection.cache_deletion_fingerprint).await;
    assert!(
        matches!(
            result,
            crate::protocol::ActionOutcome::Skipped {
                reason: crate::protocol::SkipReason::ChangedSinceInspection
            }
        ),
        "{result:?}"
    );
    assert_eq!(fs::metadata(cache).unwrap().len(), 1024 * 1024);
    let fresh = inspect().await.unwrap();
    let approved = run(fresh.cache_deletion_fingerprint).await;
    assert!(
        matches!(approved,crate::protocol::ActionOutcome::Succeeded { result:crate::protocol::ActionResult::Trashed{freed_bytes,..},.. } if freed_bytes>0),
        "{approved:?}"
    );
}

#[tokio::test]
async fn trash_does_not_delete_a_cache_excluded_from_the_confirmation() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/info/exclude"), "build/\ntarget/\n").unwrap();
    fs::create_dir(home.path("main/build")).unwrap();
    fs::write(home.path("main/build/cache"), "cache").unwrap();
    let nested = home.path("main/target/clone");
    git(&main.path, &["clone", "--local", &main.path, &nested]).await;
    fs::write(home.path("main/target/notes"), "unique").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    assert_eq!(inspection.caches.len(), 1);
    assert_eq!(inspection.caches[0].path, "build/");
    fs::rename(nested, home.path("saved")).unwrap();
    let result = trash::trash_checkout(
        &main,
        &inspection.fingerprint,
        true,
        &home.path("trash"),
        &context,
    )
    .await
    .unwrap();
    assert!(
        matches!(
            result,
            crate::protocol::ActionOutcome::Skipped {
                reason: crate::protocol::SkipReason::ChangedSinceInspection
            }
        ),
        "{result:?}"
    );
    assert_eq!(
        fs::read_to_string(home.path("main/target/notes")).unwrap(),
        "unique"
    );
}

#[tokio::test]
async fn a_worktree_left_outside_trash_keeps_its_commits() {
    use crate::actions::trash;
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let parent = home.path("external");
    fs::create_dir(&parent).unwrap();
    let outside = home.path("external/topic");
    git(&main.path, &["worktree", "move", &linked.path, &outside]).await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o555)).unwrap();
    let result =
        trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context).await;
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o755)).unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    if !std::path::Path::new(&outside).exists() {
        assert_eq!(item.worktrees.len(), 1);
        return;
    }
    git(&outside, &["commit", "--allow-empty", "-m", "only here"]).await;
    git(&outside, &["worktree", "lock", &outside]).await;
    let disconnected = home.path("disconnected");
    fs::rename(&parent, &disconnected).unwrap();
    let offline = trash::purge_checkout(&trash, &trash, &item.id, &context)
        .await
        .unwrap();
    fs::rename(&disconnected, &parent).unwrap();
    assert!(
        matches!(offline, crate::protocol::ActionOutcome::Failed { .. }),
        "{offline:?}"
    );
    let purge = trash::purge_checkout(&trash, &trash, &item.id, &context)
        .await
        .unwrap();
    assert!(
        matches!(purge, crate::protocol::ActionOutcome::Failed { .. }),
        "{purge:?}"
    );
    assert_eq!(
        git(&outside, &["log", "-1", "--format=%s"]).await,
        "only here"
    );
    assert!(matches!(
        result.unwrap(),
        crate::protocol::ActionOutcome::Failed { .. }
    ));
    trash::restore_checkout(&trash, &item.id, &context)
        .await
        .unwrap();
    assert_eq!(
        git(&main.path, &["log", "-1", "--format=%s", "topic"]).await,
        "only here"
    );
}

#[tokio::test]
async fn a_partial_restore_reports_the_remaining_path_and_retires_the_trash_entry() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::create_dir(home.path("external")).unwrap();
    git(
        &main.path,
        &[
            "worktree",
            "move",
            &linked.path,
            &home.path("external/topic"),
        ],
    )
    .await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    fs::rename(home.path("external"), home.path("previous")).unwrap();
    fs::write(home.path("external"), "occupied").unwrap();
    let result = trash::restore_checkout(&trash, &item.id, &context)
        .await
        .unwrap();
    let path = &item.worktrees[0].trashed_path;
    assert!(
        matches!(result, crate::protocol::ActionOutcome::Failed { message } if message.contains(path))
    );
    assert!(crate::store::list_trash(&trash).unwrap().is_empty());
    assert_eq!(git(path, &["branch", "--show-current"]).await, "topic");
}

#[tokio::test]
async fn a_failed_link_update_keeps_the_trashed_checkout_and_its_record() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/.git/worktrees/linked/gitdir.lock"), "busy").unwrap();
    fs::write(home.path("main/notes"), "unique").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    let result = trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    assert!(matches!(
        result,
        crate::protocol::ActionOutcome::Failed { .. }
    ));
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let path = crate::store::item_checkout_path(&trash, &item.id);
    assert_eq!(
        fs::read_to_string(format!("{path}/notes")).unwrap(),
        "unique"
    );
}

#[tokio::test]
async fn a_damaged_checkout_is_not_read_as_the_repository_around_it() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&home.path(""), &["init", "-q", "-b", "outer"]).await;
    fs::remove_dir_all(home.path("main/.git/objects")).unwrap();
    let context = context();

    for checkout in [&main, &linked] {
        let status = read_git_status(checkout).await;
        let inspection = inspect_checkout(checkout, Fetch::NotAllowed, context.cancel).await;

        assert!(status.is_err(), "{status:?}");
        assert!(inspection.is_err());
    }
}

#[tokio::test]
async fn checkout_deletion_checks_for_repositories_after_git_status() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&main.path, &["worktree", "remove", &linked.path]).await;
    let file = home.path("main/tracked");
    fs::write(&file, "original").unwrap();
    git(&main.path, &["add", "tracked"]).await;
    git(&main.path, &["commit", "-m", "track file"]).await;
    fs::write(&file, "changed!").unwrap();
    fs::write(home.path("main/.git/info/exclude"), "vendor/\n").unwrap();
    fs::create_dir(home.path("main/vendor")).unwrap();
    fs::write(home.path("main/vendor/keep"), "keep").unwrap();
    git(
        &main.path,
        &["clone", "--local", &main.path, &home.path("clone")],
    )
    .await;
    fs::write(home.path("clone/notes"), "uncommitted").unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    assert!(inspection.deletion_problem.is_none());
    fs::write(
        home.path("main/.git/info/attributes"),
        "tracked filter=move\n",
    )
    .unwrap();
    git(
        &main.path,
        &[
            "config",
            "filter.move.clean",
            "if test -d ../clone; then mv ../clone vendor/inner; fi; cat",
        ],
    )
    .await;
    let outcome = trash::delete_checkout(
        &main,
        &inspection.fingerprint,
        true,
        Fetch::NotAllowed,
        &context,
    )
    .await
    .unwrap();
    assert!(
        !std::path::Path::new(&home.path("clone")).exists(),
        "Git did not run the filter"
    );
    assert!(
        matches!(outcome, crate::protocol::ActionOutcome::Failed { .. }),
        "{outcome:?}"
    );
    assert_eq!(
        fs::read_to_string(home.path("main/vendor/inner/notes")).unwrap(),
        "uncommitted"
    );
}

#[tokio::test]
async fn offline_worktrees_keep_their_git_data_on_permanent_deletion_and_purge() {
    use crate::actions::trash;
    use crate::protocol::ActionOutcome;

    for purge in [true, false] {
        let home = Sandbox::new();
        let (main, linked) = worktree_pair(&home).await;
        git(&linked.path, &["switch", "--detach"]).await;
        git(
            &linked.path,
            &["commit", "--allow-empty", "-m", "offline work"],
        )
        .await;
        git(&main.path, &["worktree", "lock", &linked.path]).await;
        fs::rename(&linked.path, home.path("offline")).unwrap();

        let context = context();
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
            .await
            .unwrap();
        let trash = home.path("trash");
        if purge {
            trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
                .await
                .unwrap();
            let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
            let outcome = trash::purge_checkout(&trash, &trash, &item.id, &context)
                .await
                .unwrap();
            assert!(
                matches!(outcome, ActionOutcome::Failed { .. }),
                "{outcome:?}"
            );
            fs::rename(home.path("offline"), &linked.path).unwrap();
            trash::restore_checkout(&trash, &item.id, &context)
                .await
                .unwrap();
        } else {
            let outcome = trash::delete_checkout(
                &main,
                &inspection.fingerprint,
                true,
                Fetch::NotAllowed,
                &context,
            )
            .await
            .unwrap();
            assert!(
                matches!(outcome, ActionOutcome::Failed { .. }),
                "{outcome:?}"
            );
            fs::rename(home.path("offline"), &linked.path).unwrap();
        }
        assert!(inspection.deletion_problem.unwrap().contains(&linked.path));
        assert_eq!(
            git(&linked.path, &["log", "-1", "--format=%s"]).await,
            "offline work"
        );
    }
}

#[tokio::test]
async fn a_numbered_restore_reports_a_worktree_that_still_points_to_the_original_path() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&main.path, &["worktree", "lock", &linked.path]).await;
    fs::rename(&linked.path, home.path("offline")).unwrap();
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    fs::rename(home.path("offline"), &linked.path).unwrap();
    fs::create_dir(&main.path).unwrap();
    let before = fs::read(home.path("linked/.git")).unwrap();
    let result = trash::restore_checkout(&trash, &item.id, &context)
        .await
        .unwrap();
    let restored = home.path("main-2");
    assert_eq!(git(&restored, &["branch", "--show-current"]).await, "main");
    assert_eq!(fs::read(home.path("linked/.git")).unwrap(), before);
    assert!(crate::git::locate_checkout(&linked.path).await.is_none());
    assert!(
        matches!(&result, crate::protocol::ActionOutcome::Failed { message }
            if message.contains(&linked.path) && message.contains(&restored)),
        "{result:?}"
    );
}

#[tokio::test]
async fn trash_distinguishes_a_disconnected_worktree_from_one_removed_by_git() {
    use crate::actions::trash;
    for restore in [true, false] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let context = context();
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
            .await
            .unwrap();
        let trash = home.path("trash");
        trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
            .await
            .unwrap();
        let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
        let checkout = crate::store::item_checkout_path(&trash, &item.id);
        let path = &item.worktrees[0].trashed_path;
        let action = async || {
            if restore {
                trash::restore_checkout(&trash, &item.id, &context).await
            } else {
                trash::purge_checkout(&trash, &trash, &item.id, &context).await
            }
            .unwrap()
        };
        fs::rename(path, home.path("offline")).unwrap();
        assert!(matches!(
            action().await,
            crate::protocol::ActionOutcome::Failed { .. }
        ));
        fs::rename(home.path("offline"), path).unwrap();
        git(&checkout, &["worktree", "remove", path]).await;
        let result = action().await;
        assert!(
            matches!(result, crate::protocol::ActionOutcome::Succeeded { .. }),
            "{result:?}"
        );
        assert_eq!(std::path::Path::new(&main.path).exists(), restore);
        assert!(crate::store::list_trash(&trash).unwrap().is_empty());
    }
}

#[tokio::test]
async fn a_symlinked_trash_folder_can_restore_and_purge_linked_worktrees() {
    use crate::actions::trash;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let nested = home.path("main/nested");
    git(&main.path, &["worktree", "add", "-b", "nested", &nested]).await;
    let trash = home.path("trash");
    fs::create_dir_all(home.path("volume/data")).unwrap();
    std::os::unix::fs::symlink("volume/data", &trash).unwrap();
    let context = context();
    for restore in [true, false] {
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
            .await
            .unwrap();
        trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
            .await
            .unwrap();
        let mut item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
        let saved = &mut item.worktrees[0].trashed_path;
        *saved = saved.replacen(&home.path("volume/data"), &trash, 1);
        if !restore {
            let registration =
                std::path::Path::new(&crate::store::item_checkout_path(&trash, &item.id))
                    .join(".git/worktrees/linked/gitdir");
            fs::write(registration, format!("{saved}/.git\n")).unwrap();
        }
        fs::write(
            home.path(&format!("trash/{}/item.json", item.id)),
            serde_json::to_vec(&item).unwrap(),
        )
        .unwrap();
        let result = if restore {
            trash::restore_checkout(&trash, &item.id, &context).await
        } else {
            trash::purge_checkout(&trash, &trash, &item.id, &context).await
        }
        .unwrap();
        assert!(
            matches!(result, crate::protocol::ActionOutcome::Succeeded { .. }),
            "{result:?}"
        );
        if restore {
            assert_eq!(
                git(&linked.path, &["branch", "--show-current"]).await,
                "topic"
            );
            assert_eq!(git(&nested, &["branch", "--show-current"]).await, "nested");
            git(&main.path, &["worktree", "remove", &nested]).await;
        }
        assert!(!std::path::Path::new(&item.worktrees[0].trashed_path).exists());
    }
}

#[tokio::test]
async fn moving_a_checkout_preserves_the_portability_of_relative_worktree_links() {
    use crate::actions::moves;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let topic = home.path("relative");
    git(
        &main.path,
        &[
            "-c",
            "worktree.useRelativePaths=true",
            "worktree",
            "add",
            "-b",
            "portable",
            &topic,
        ],
    )
    .await;
    let relative = fs::read_to_string(home.path("relative/.git"))
        .unwrap()
        .starts_with("gitdir: ..");
    fs::create_dir_all(home.path("archive/volume/trees")).unwrap();
    std::os::unix::fs::symlink("volume/trees", home.path("archive/trees")).unwrap();
    let plan = moves::plan_checkout_move(
        &main.path,
        &main.common_directory,
        &home.path("archive/main"),
        |tree| Some(home.path(&format!("archive/trees/{}", crate::paths::basename(tree)))),
        moves::WhenTaken::Refuse,
    )
    .await
    .unwrap()
    .unwrap();
    let context = context();
    let moved = moves::perform_checkout_move(&plan, &context).await.unwrap();
    assert!(moved.problem.is_none());
    let root = if relative {
        fs::rename(home.path("archive"), home.path("relocated")).unwrap();
        "relocated"
    } else {
        "archive"
    };
    let path = home.path(&format!("{root}/volume/trees/relative"));
    assert_eq!(git(&path, &["branch", "--show-current"]).await, "portable");
    let listed = crate::git::list_worktrees(&home.path(&format!("{root}/main")))
        .await
        .unwrap();
    assert!(
        listed
            .iter()
            .any(|tree| tree.path == path && !tree.prunable)
    );
}

#[tokio::test]
async fn a_checkout_below_a_linked_projects_folder_archives_and_comes_back() {
    use crate::actions::archive::{Folders, archive_checkout, unarchive_checkout};
    use crate::protocol::{ActionOutcome, ActionResult};
    let home = Sandbox::new();
    let (origin, _) = worktree_pair(&home).await;
    fs::create_dir_all(home.path("disk/Projects/group")).unwrap();
    std::os::unix::fs::symlink("disk/Projects", home.path("Projects")).unwrap();
    let app = home.path("disk/Projects/group/app");
    let tree = home.path("disk/Projects/group/tree");
    git(&home.path(""), &["clone", "-q", &origin.path, &app]).await;
    git(&app, &["worktree", "add", "-b", "tree", &tree]).await;
    let folders = Folders {
        roots: vec![home.path("Projects")],
        archive_folder: Some(home.path("Projects/Archive")),
    };
    let discover = async || {
        let found =
            crate::discovery::discover_checkouts(&folders.roots, folders.archive_folder.as_deref())
                .await
                .locations;
        let at = |path: &str| found.iter().find(|location| location.path == path).cloned();
        (at(&app), at(&tree), found.clone())
    };
    let context = context();

    let (main, _, _) = discover().await;
    let archived = archive_checkout(&main.unwrap(), &folders, &context)
        .await
        .unwrap();
    let kept = home.path("disk/Projects/Archive/group/app");
    assert!(
        matches!(&archived, ActionOutcome::Succeeded { result: ActionResult::Archived { path, .. } } if *path == kept),
        "{archived:?}"
    );

    let (_, _, found) = discover().await;
    let original = |location: &CheckoutLocation| match &location.placement {
        Placement::Archive { original_path, .. } => original_path.clone(),
        Placement::Repositories => None,
    };
    assert_eq!(found.len(), 2);
    assert!(
        found
            .iter()
            .any(|location| original(location) == Some(app.clone()))
    );
    assert!(
        found
            .iter()
            .any(|location| original(location) == Some(tree.clone()))
    );

    let main = found.iter().find(|location| location.path == kept).unwrap();
    unarchive_checkout(main, &folders, &context).await.unwrap();

    let (main, linked, _) = discover().await;
    assert_eq!(main.unwrap().placement, Placement::Repositories);
    assert_eq!(linked.unwrap().placement, Placement::Repositories);
}

#[tokio::test]
async fn emptying_the_trash_removes_finder_metadata_even_after_an_interruption() {
    use crate::actions::trash;
    use crate::protocol::ActionOutcome;

    for stopped in [false, true] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let context = context();
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
            .await
            .unwrap();
        let trash = home.path("trash");
        trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
            .await
            .unwrap();
        let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
        let folder = crate::store::item_directory(&trash, &item.id);
        let metadata = format!("{folder}/.DS_Store");
        if stopped {
            fs::remove_dir_all(crate::store::item_checkout_path(&trash, &item.id)).unwrap();
            fs::remove_dir_all(format!("{folder}/worktrees")).unwrap();
            fs::create_dir(&metadata).unwrap();
            assert!(!matches!(
                trash::purge_checkout(&trash, &trash, &item.id, &context).await,
                Ok(ActionOutcome::Succeeded { .. })
            ));
            assert!(crate::store::read_trash_item(&trash, &item.id).is_some());
            fs::remove_dir(&metadata).unwrap();
        }
        fs::write(metadata, "Finder metadata").unwrap();

        let result = trash::purge_checkout(&trash, &trash, &item.id, &context).await;
        assert!(
            matches!(result, Ok(ActionOutcome::Succeeded { .. })),
            "{result:?}"
        );
        assert!(!std::path::Path::new(&folder).try_exists().unwrap());
    }
}

#[tokio::test]
async fn emptying_the_trash_can_finish_when_only_the_record_remains() {
    use crate::actions::trash;
    use crate::protocol::ActionOutcome;
    use std::os::unix::fs::PermissionsExt;

    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let context = context();
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
        .await
        .unwrap();
    let trash = home.path("trash");
    trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
        .await
        .unwrap();
    let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
    let folder = crate::store::item_directory(&trash, &item.id);
    fs::remove_dir_all(crate::store::item_checkout_path(&trash, &item.id)).unwrap();
    let purge = || trash::purge_checkout(&trash, &trash, &item.id, &context);
    assert!(!matches!(
        purge().await,
        Ok(ActionOutcome::Succeeded { .. })
    ));
    assert!(fs::metadata(&item.worktrees[0].trashed_path).is_ok());
    fs::remove_dir_all(format!("{folder}/worktrees")).unwrap();

    fs::set_permissions(&folder, fs::Permissions::from_mode(0o300)).unwrap();
    assert!(!matches!(
        purge().await,
        Ok(ActionOutcome::Succeeded { .. })
    ));
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        crate::store::list_trash(&trash).unwrap(),
        std::slice::from_ref(&item)
    );

    let result = purge().await;
    assert!(
        matches!(result, Ok(ActionOutcome::Succeeded { .. })),
        "{result:?}"
    );
    assert!(crate::store::list_trash(&trash).unwrap().is_empty());
}

#[tokio::test]
async fn emptying_the_trash_can_finish_after_it_was_stopped_partway() {
    use crate::actions::trash;
    use crate::protocol::ActionOutcome;
    use std::os::unix::fs::PermissionsExt;

    for stopped_in in ["main", "linked", "extra"] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        fs::create_dir_all(home.path(&format!("{stopped_in}/locked"))).unwrap();
        fs::write(home.path(&format!("{stopped_in}/locked/file")), "kept").unwrap();
        let context = context();
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, context.cancel)
            .await
            .unwrap();
        let trash = home.path("trash");
        trash::trash_checkout(&main, &inspection.fingerprint, false, &trash, &context)
            .await
            .unwrap();
        let item = crate::store::list_trash(&trash).unwrap().pop().unwrap();
        let folder = home.path(&format!("trash/{}", item.id));
        fs::write(format!("{folder}/.DS_Store"), "Finder metadata").unwrap();
        let (locked, locked_after) = if stopped_in == "extra" {
            let locked = format!("{folder}/locked");
            fs::rename(home.path("extra/locked"), &locked).unwrap();
            (locked.clone(), locked)
        } else if stopped_in == "main" {
            (
                format!(
                    "{}/locked",
                    crate::store::item_checkout_path(&trash, &item.id)
                ),
                format!("{folder}/deleting/locked"),
            )
        } else {
            let locked = format!("{}/locked", item.worktrees[0].trashed_path);
            (locked.clone(), locked)
        };
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o500)).unwrap();

        let stopped = trash::purge_checkout(&trash, &trash, &item.id, &context)
            .await
            .unwrap();
        assert!(
            matches!(stopped, ActionOutcome::Failed { .. }),
            "{stopped:?}"
        );
        assert_eq!(
            crate::store::list_trash(&trash).unwrap(),
            std::slice::from_ref(&item)
        );

        fs::set_permissions(&locked_after, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(crate::store::deletion_began(&trash, &item.id));
        let restored = trash::restore_checkout(&trash, &item.id, &context).await;
        assert!(
            matches!(&restored, Ok(ActionOutcome::Failed { message }) if message.contains(&folder)),
            "{restored:?}"
        );

        let purged = trash::purge_checkout(&trash, &trash, &item.id, &context).await;
        assert!(
            matches!(purged, Ok(ActionOutcome::Succeeded { .. })),
            "{purged:?}"
        );
        assert!(crate::store::list_trash(&trash).unwrap().is_empty());
    }
}

#[tokio::test]
async fn reads_a_detached_commit_when_git_is_set_to_show_signatures() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let checker = home.path("checker");
    fs::write(&checker, "#!/bin/sh\necho 'Good signature' >&2\n").unwrap();
    fs::set_permissions(&checker, fs::Permissions::from_mode(0o700)).unwrap();
    let signature =
        "gpgsig -----BEGIN PGP SIGNATURE-----\n \n fixture\n -----END PGP SIGNATURE-----";
    let commit = git(&main.path, &["cat-file", "commit", "HEAD"]).await;
    let (header, message) = commit.split_once("\n\n").unwrap();
    let signed = home.path("signed");
    fs::write(&signed, format!("{header}\n{signature}\n\n{message}\n")).unwrap();
    let sha = git(&main.path, &["hash-object", "-t", "commit", "-w", &signed]).await;
    git(&main.path, &["switch", "--detach", &sha]).await;
    git(&main.path, &["config", "gpg.program", &checker]).await;
    git(&main.path, &["config", "log.showSignature", "true"]).await;

    let status = read_git_status(&main).await.unwrap();

    assert_eq!(status.last_commit.unwrap().sha, sha);
}

#[tokio::test]
async fn lists_linked_worktrees_after_the_git_directory_moves() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let move_to = async |name| {
        let directory = format!("--separate-git-dir={}", home.path(name));
        git(&main.path, &["init", "-q", &directory]).await;
    };
    let listed = async |checkout: &CheckoutLocation| -> Vec<String> {
        let status = read_git_status(checkout).await.unwrap();
        status.worktrees.into_iter().map(|tree| tree.path).collect()
    };

    move_to("metadata").await;
    assert_eq!(listed(&main).await, [linked.path.as_str()]);

    let separate = crate::git::locate_checkout(&main.path).await.unwrap();
    move_to("metadata-again ").await;
    assert_eq!(listed(&separate).await, [linked.path.as_str()]);
    let current = locate_checkout(&main.path).await.unwrap();
    assert_eq!(current.worktree, Worktree::Main);
    assert_eq!(listed(&current).await, [linked.path.as_str()]);
}

#[tokio::test]
async fn a_stalled_git_file_does_not_mark_the_shared_metadata_as_silent() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let metadata = home.path("metadata");
    git(&main.path, &["init", "-q", "--separate-git-dir", &metadata]).await;
    let main = locate_checkout(&main.path).await.unwrap();
    let linked = locate_checkout(&linked.path).await.unwrap();
    let file = home.path("main/.git");
    fs::rename(&file, home.path("pointer")).unwrap();
    assert!(
        Command::new("mkfifo")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let read = read_git_status(&main).await;
    let silent = crate::silent_drives::is_silent(&linked.common_directory);
    let writer = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&file)
        .unwrap();
    fs::rename(home.path("pointer"), file).unwrap();
    drop(writer);
    assert!(read.is_err());
    assert!(!silent);
    assert!(read_git_status(&linked).await.is_ok());
}

#[tokio::test]
async fn reports_commits_only_a_detached_head_holds() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let commit = async |message| {
        git(&linked.path, &["commit", "--allow-empty", "-m", message]).await;
    };
    let unpushed = async || match read_git_status(&linked).await.unwrap().head {
        Head::Detached { unpushed_commits } => unpushed_commits,
        head => panic!("{head:?} isn't detached"),
    };
    git(&linked.path, &["switch", "--detach"]).await;
    let sha = git(&linked.path, &["rev-parse", "HEAD"]).await;
    fs::write(format!("{}/{sha}", linked.path), "").unwrap();
    assert_eq!(unpushed().await, 0);

    for message in ["one", "two", "three", "four"] {
        commit(message).await;
    }
    assert_eq!(unpushed().await, 4);

    let at = async |revision| git(&linked.path, &["rev-parse", revision]).await;
    let (three, two, one) = (at("HEAD~1").await, at("HEAD~2").await, at("HEAD~3").await);
    git(
        &main.path,
        &[
            "update-ref",
            "refs/fleetfrog/deleted/1790000000000/kept",
            &three,
        ],
    )
    .await;
    assert_eq!(unpushed().await, 4);
    git(
        &main.path,
        &["update-ref", "refs/remotes/origin/work", &one],
    )
    .await;
    assert_eq!(unpushed().await, 3);
    git(&main.path, &["tag", "kept", &two]).await;
    assert_eq!(unpushed().await, 2);
    git(&main.path, &["branch", "kept", &three]).await;
    assert_eq!(unpushed().await, 1);
}

#[tokio::test]
async fn a_worktree_linked_by_a_relative_path_is_already_known() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let relative = home.path("relative");

    git(
        &main.path,
        &[
            "-c",
            "worktree.useRelativePaths=true",
            "worktree",
            "add",
            "-b",
            "relative",
            &relative,
        ],
    )
    .await;

    let folders = LocalFolders {
        roots: Vec::new(),
        archive: None,
    };
    let known = [
        main.clone(),
        locate_checkout(&home.path("linked")).await.unwrap(),
    ];
    let unknown = find_unknown_checkouts(&folders, &known).await;

    assert_eq!(
        unknown
            .iter()
            .map(|checkout| &checkout.directory)
            .collect::<Vec<_>>(),
        [&relative]
    );

    let known = [&known[..], &[locate_checkout(&relative).await.unwrap()]].concat();

    assert_eq!(find_unknown_checkouts(&folders, &known).await, []);
}

#[tokio::test]
async fn a_first_commit_shows_when_the_git_directory_is_elsewhere() {
    let home = Sandbox::new();
    let main = home.path("projects/main");
    let folders = LocalFolders {
        roots: vec![home.path("projects")],
        archive: None,
    };

    git(
        &home.path(""),
        &[
            "init",
            "-q",
            "--separate-git-dir",
            &home.path("storage"),
            &main,
        ],
    )
    .await;
    git(&main, &["config", "user.name", "Fixture"]).await;
    git(&main, &["config", "user.email", "fixture@example.com"]).await;

    let before = find_unknown_checkouts(&folders, &[]).await;

    git(&main, &["commit", "--allow-empty", "-m", "one"]).await;

    let after = find_unknown_checkouts(&folders, &[]).await;

    assert_eq!([before.len(), after.len()], [1, 1]);
    assert_ne!(before, after);
}

async fn check_a_worktrees_own_settings_stay_its_own(format: &str) {
    let home = Sandbox::new();
    let main = home.path("main");
    let linked = home.path("linked");

    git(
        &home.path(""),
        &[
            "-c",
            &format!("init.defaultRefFormat={format}"),
            "init",
            "-q",
            "-b",
            "main",
            &main,
        ],
    )
    .await;

    for arguments in [
        &["config", "user.name", "Fixture"][..],
        &["config", "user.email", "fixture@example.com"],
        &["commit", "--allow-empty", "-m", "initial"],
        &["remote", "add", "origin", "https://example.com/shop.git"],
        &["update-ref", "refs/remotes/origin/main", "main"],
        &["config", "branch.main.remote", "origin"],
        &["config", "extensions.worktreeConfig", "true"],
        &["worktree", "add", "-b", "topic", &linked],
    ] {
        git(&main, arguments).await;
    }

    git(
        &linked,
        &[
            "config",
            "--worktree",
            "branch.main.merge",
            "refs/heads/main",
        ],
    )
    .await;

    let refs = OnceCell::new();
    let linked = locate_checkout(&linked).await.unwrap();
    let main = locate_checkout(&main).await.unwrap();

    read_worktree_status(&linked, &refs).await.unwrap();

    let status = read_worktree_status(&main, &refs).await.unwrap();
    let branch = status
        .branches
        .items
        .iter()
        .find(|branch| branch.name == "main")
        .unwrap();

    assert_eq!(branch.upstream, None);
}

#[tokio::test]
async fn a_worktrees_own_settings_stay_out_of_the_repositorys_branches() {
    check_a_worktrees_own_settings_stay_its_own("files").await;
    check_a_worktrees_own_settings_stay_its_own("reftable").await;
}

#[tokio::test]
async fn inspection_rejects_incomplete_branch_counts() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&linked.path, &["commit", "--allow-empty", "-m", "unsent"]).await;
    git(&main.path, &["branch", "private/unsent", "topic"]).await;
    for name in ["topic", "private"] {
        let path = home.path(&format!("main/.git/refs/heads/{name}"));
        let permissions = fs::metadata(&path).unwrap().permissions();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        let denied = fs::File::open(&path).is_err();
        let inspection = inspect_checkout(&main, Fetch::NotAllowed, &Cancel::new()).await;
        fs::set_permissions(&path, permissions).unwrap();
        if denied {
            assert!(inspection.is_err(), "incomplete inspection for {name}");
        }
    }
    assert!(
        inspect_checkout(&main, Fetch::NotAllowed, &Cancel::new())
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn stashing_in_a_healthy_checkout_does_not_need_access_to_its_sibling() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::write(home.path("main/notes"), "fruit").unwrap();
    let permissions = fs::metadata(&linked.path).unwrap().permissions();
    fs::set_permissions(&linked.path, fs::Permissions::from_mode(0o000)).unwrap();
    let result = crate::actions::git_actions::stash_changes(&main, &context()).await;
    fs::set_permissions(&linked.path, permissions).unwrap();
    assert!(
        matches!(result, Ok(crate::protocol::ActionOutcome::Succeeded { .. })),
        "{result:?}"
    );
}

#[tokio::test]
async fn an_unreadable_stash_log_is_not_an_empty_stash_list() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/work"), "only copy").unwrap();
    git(&main.path, &["stash", "push", "-u"]).await;
    let log = home.path("main/.git/logs/refs/stash");
    fs::set_permissions(&log, fs::Permissions::from_mode(0o000)).unwrap();
    let denied = fs::File::open(&log).is_err();
    let reading = read_worktree_status(&main, &OnceCell::new()).await;
    let inspection = inspect_checkout(&main, Fetch::NotAllowed, &Cancel::new()).await;
    fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).unwrap();
    if denied {
        assert!(
            reading.is_err() && inspection.is_err(),
            "read {:?}, inspected {:?}",
            reading.map(|s| s.stashes.total),
            inspection.map(|s| s.stashes)
        );
    }
    assert_eq!(read_git_status(&main).await.unwrap().stashes.total, 1);
}

#[tokio::test]
async fn an_unborn_branch_does_not_pick_between_unrelated_histories() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    git(&main.path, &["switch", "--orphan", "other"]).await;
    assert_eq!(
        locate_checkout(&main.path).await.unwrap().identity,
        main.identity
    );
    git(&main.path, &["commit", "--allow-empty", "-m", "other"]).await;
    git(&main.path, &["switch", "--orphan", "new"]).await;
    assert!(locate_checkout(&main.path).await.is_none());
    git(
        &main.path,
        &["update-ref", "refs/fleetfrog/deleted/123/other", "other"],
    )
    .await;
    git(&main.path, &["branch", "-D", "other"]).await;
    assert_eq!(
        locate_checkout(&main.path).await.unwrap().identity,
        main.identity
    );
}

#[tokio::test]
async fn a_missing_detached_commit_does_not_borrow_the_identity_of_a_local_branch() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let commit = git(&main.path, &["rev-parse", "HEAD"]).await;
    fs::write(home.path("main/.git/HEAD"), "1".repeat(commit.len())).unwrap();
    assert!(locate_checkout(&main.path).await.is_none());
}

#[tokio::test]
async fn an_unborn_checkout_can_restore_its_last_branch_from_trash_after_discovery() {
    use crate::actions::git_actions;
    use crate::protocol::BranchAtCommit;

    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&main.path, &["worktree", "remove", &linked.path]).await;
    git(&main.path, &["branch", "-d", "topic"]).await;
    let sha = git(&main.path, &["rev-parse", "main"]).await;
    git(&main.path, &["switch", "--orphan", "new"]).await;
    let branch = BranchAtCommit {
        name: "main".into(),
        sha: sha.clone(),
    };
    git_actions::delete_branches(&main, &[branch], &context())
        .await
        .unwrap();
    assert!(git(&main.path, &["branch", "--list"]).await.is_empty());
    let found = locate_checkout(&main.path).await.unwrap();
    assert_eq!(found.identity, main.identity);
    let status = read_git_status(&found).await.unwrap();
    git_actions::restore_branch(&found, &status.deleted_branches.items[0].r#ref, &context())
        .await
        .unwrap();
    assert_eq!(git(&found.path, &["rev-parse", "main"]).await, sha);
}

async fn reviewed_head(checkout: &CheckoutLocation) -> crate::protocol::GitGuard {
    crate::protocol::GitGuard {
        repository_key: checkout.identity.key(),
        branch: Some("main".into()),
        commit: Some(git(&checkout.path, &["rev-parse", "HEAD"]).await),
        upstream: None,
        changes: None,
    }
}

#[tokio::test]
async fn guarded_pull_skips_a_different_branch_or_commit_at_the_front_of_the_queue() {
    use crate::actions::git_actions::pull_checkout;
    use crate::protocol::{SkipReason, skipped};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let review = reviewed_head(&main).await;
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };
    let pull = async || {
        pull_checkout(&main, &review.repository_key, &action)
            .await
            .unwrap()
    };
    git(&main.path, &["switch", "-c", "other"]).await;
    assert_eq!(pull().await, skipped(SkipReason::ChangedSinceInspection));
    git(&main.path, &["switch", "main"]).await;
    git(&main.path, &["commit", "--allow-empty", "-m", "another"]).await;
    assert_eq!(pull().await, skipped(SkipReason::ChangedSinceInspection));
}

#[tokio::test]
async fn a_clean_pull_guard_blocks_untracked_files_created_after_review() {
    use crate::actions::git_actions::pull_checkout;
    use crate::protocol::{ReviewedChanges, SkipReason, skipped};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let mut review = reviewed_head(&main).await;
    review.changes = Some(ReviewedChanges {
        changed: vec![],
        untracked: vec![],
    });
    fs::write(home.path("main/untracked"), "keep this").unwrap();
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };

    assert_eq!(
        pull_checkout(&main, &review.repository_key, &action)
            .await
            .unwrap(),
        skipped(SkipReason::ChangedSinceInspection),
    );
}

#[tokio::test]
async fn fast_forward_updates_only_the_reviewed_parked_branch() {
    use crate::actions::git_actions::fast_forward_branch;
    use crate::protocol::{ActionResult, BranchAtCommit, SkipReason, skipped, succeeded};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let head = git(&main.path, &["rev-parse", "HEAD"]).await;
    git(&main.path, &["branch", "parked", "topic"]).await;
    git(
        &main.path,
        &["branch", "--set-upstream-to", "topic", "parked"],
    )
    .await;
    let expected = BranchAtCommit {
        name: "parked".into(),
        sha: git(&main.path, &["rev-parse", "parked"]).await,
    };
    let run = async || {
        fast_forward_branch(&main, &main.identity.key(), &expected, "topic", &context())
            .await
            .unwrap()
    };

    git(&linked.path, &["commit", "--allow-empty", "-m", "next"]).await;
    let next = git(&linked.path, &["rev-parse", "HEAD"]).await;
    let other = home.path("other");
    git(&main.path, &["worktree", "add", &other, "parked"]).await;
    assert_eq!(
        run().await,
        skipped(SkipReason::BranchCheckedOut {
            branch: "parked".into()
        })
    );
    git(&main.path, &["worktree", "remove", &other]).await;

    assert_eq!(
        run().await,
        succeeded(ActionResult::FastForwarded { commits: 1 })
    );
    assert_eq!(git(&main.path, &["rev-parse", "parked"]).await, next);
    assert_eq!(git(&main.path, &["rev-parse", "HEAD"]).await, head);
    assert_eq!(git(&linked.path, &["rev-parse", "HEAD"]).await, next);
    assert_eq!(run().await, skipped(SkipReason::ChangedSinceInspection));
}

#[tokio::test]
async fn guarded_pull_skips_a_retargeted_upstream() {
    use crate::actions::git_actions::pull_checkout;
    use crate::protocol::{SkipReason, skipped};
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    git(&main.path, &["branch", "original"]).await;
    git(&main.path, &["branch", "--set-upstream-to", "original"]).await;
    let mut review = reviewed_head(&main).await;
    review.upstream = Some("original".into());
    git(&linked.path, &["commit", "--allow-empty", "-m", "another"]).await;
    git(&main.path, &["branch", "--set-upstream-to", "topic"]).await;
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };
    assert_eq!(
        pull_checkout(&main, &review.repository_key, &action)
            .await
            .unwrap(),
        skipped(SkipReason::ChangedSinceInspection)
    );
    assert_eq!(
        git(&main.path, &["rev-parse", "HEAD"]).await,
        review.commit.unwrap()
    );
}

#[tokio::test]
async fn guarded_switch_and_stash_skip_a_replacement_repo_at_the_same_commit() {
    use crate::actions::git_actions::{stash_changes, switch_branch};
    use crate::protocol::{SkipReason, skipped};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let review = reviewed_head(&main).await;
    git(&main.path, &["branch", "next"]).await;
    fs::rename(&main.path, home.path("moved")).unwrap();
    git(&home.path(""), &["clone", &home.path("moved"), &main.path]).await;
    git(
        &main.path,
        &[
            "remote",
            "set-url",
            "origin",
            "https://example.invalid/other.git",
        ],
    )
    .await;
    git(&main.path, &["branch", "next"]).await;
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };
    assert_eq!(
        switch_branch(&main, "next", false, false, &action)
            .await
            .unwrap(),
        skipped(SkipReason::ChangedSinceInspection)
    );
    fs::write(home.path("main/notes"), "keep me").unwrap();
    assert_eq!(
        stash_changes(&main, &action).await.unwrap(),
        skipped(SkipReason::ChangedSinceInspection)
    );
    assert_eq!(git(&main.path, &["branch", "--show-current"]).await, "main");
    assert_eq!(
        fs::read_to_string(home.path("main/notes")).unwrap(),
        "keep me"
    );
}

#[tokio::test]
async fn untracked_work_where_git_puts_a_tracked_file_back_is_never_lost() {
    use crate::actions::git_actions::{discard_changes, stash_changes, switch_branch};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/plan"), "tracked").unwrap();
    fs::create_dir(home.path("main/notes")).unwrap();
    fs::write(home.path("main/notes/today"), "tracked").unwrap();
    fs::write(home.path("main/.gitignore"), "*.log\n").unwrap();
    git(&main.path, &["add", "."]).await;
    git(&main.path, &["commit", "-m", "Plan"]).await;
    git(&main.path, &["branch", "next"]).await;

    let refuses = async |lost: &str| {
        for outcome in [
            switch_branch(&main, "next", false, true, &context()).await,
            stash_changes(&main, &context()).await,
            discard_changes(&main, &context()).await,
        ] {
            let message = format!("{outcome:?}");
            assert!(message.contains(lost), "{message}");
        }
        assert!(fs::exists(home.path(&format!("main/{lost}"))).unwrap());
        assert_eq!(git(&main.path, &["stash", "list"]).await, "");
    };

    git(&main.path, &["mv", "plan", "old-plan"]).await;
    fs::create_dir(home.path("main/plan")).unwrap();
    fs::write(home.path("main/plan/work"), "only copy").unwrap();
    refuses("plan/work").await;
    fs::rename(home.path("main/plan/work"), home.path("main/plan/run.log")).unwrap();
    refuses("plan/run.log").await;
    fs::remove_dir_all(home.path("main/plan")).unwrap();
    git(&main.path, &["reset", "--hard"]).await;

    fs::remove_file(home.path("main/plan")).unwrap();
    git(&home.path("main"), &["init", "plan"]).await;
    git(
        &home.path("main/plan"),
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "Inner",
        ],
    )
    .await;
    refuses("plan").await;
    fs::remove_dir_all(home.path("main/plan")).unwrap();
    git(&main.path, &["reset", "--hard"]).await;

    fs::remove_dir_all(home.path("main/notes")).unwrap();
    fs::write(home.path("main/notes"), "only copy").unwrap();
    refuses("notes").await;

    git(&main.path, &["add", "."]).await;
    switch_branch(&main, "next", false, true, &context())
        .await
        .unwrap();
    assert_eq!(git(&main.path, &["branch", "--show-current"]).await, "next");
    assert_eq!(
        fs::read_to_string(home.path("main/notes/today")).unwrap(),
        "tracked"
    );
}

#[tokio::test]
async fn guarded_stash_leaves_a_new_file_and_the_reviewed_file_in_place() {
    use crate::actions::git_actions::stash_changes;
    use crate::protocol::{ActionOutcome, ReviewedChanges, SkipReason, skipped};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/notes"), "keep me").unwrap();
    let mut review = reviewed_head(&main).await;
    review.changes = Some(ReviewedChanges {
        changed: vec![],
        untracked: vec!["notes".into()],
    });
    fs::write(home.path("main/later"), "new").unwrap();
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };
    assert_eq!(
        stash_changes(&main, &action).await.unwrap(),
        skipped(SkipReason::ChangedSinceInspection)
    );
    assert_eq!(
        fs::read_to_string(home.path("main/notes")).unwrap(),
        "keep me"
    );
    assert_eq!(fs::read_to_string(home.path("main/later")).unwrap(), "new");
    assert_eq!(git(&main.path, &["stash", "list"]).await, "");
    review
        .changes
        .as_mut()
        .unwrap()
        .untracked
        .insert(0, "later".into());
    let action = crate::actions::Context {
        guard: Some(&review),
        ..context()
    };
    assert!(matches!(
        stash_changes(&main, &action).await.unwrap(),
        ActionOutcome::Succeeded { .. }
    ));
}

#[tokio::test]
async fn guarded_discard_leaves_unreviewed_work_and_trashes_only_what_was_reviewed() {
    use crate::actions::git_actions::discard_changes;
    use crate::protocol::{ActionOutcome, ReviewedChanges, SkipReason, skipped};
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::write(home.path("main/notes"), "reviewed").unwrap();
    let mut review = reviewed_head(&main).await;
    review.changes = Some(ReviewedChanges {
        changed: vec![],
        untracked: vec!["notes".into()],
    });
    fs::write(home.path("main/later"), "new").unwrap();
    let discard = async |review: &crate::protocol::GitGuard| {
        let action = crate::actions::Context {
            guard: Some(review),
            ..context()
        };
        discard_changes(&main, &action).await.unwrap()
    };
    assert_eq!(
        discard(&review).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    assert_eq!(
        fs::read_to_string(home.path("main/notes")).unwrap(),
        "reviewed"
    );
    assert_eq!(fs::read_to_string(home.path("main/later")).unwrap(), "new");
    fs::remove_file(home.path("main/later")).unwrap();
    git(&main.path, &["commit", "--allow-empty", "-m", "another"]).await;
    assert_eq!(
        discard(&review).await,
        skipped(SkipReason::ChangedSinceInspection)
    );
    review.commit = Some(git(&main.path, &["rev-parse", "HEAD"]).await);
    assert!(matches!(
        discard(&review).await,
        ActionOutcome::Succeeded { .. }
    ));
    assert!(!std::path::Path::new(&home.path("main/notes")).exists());
    let status = read_git_status(&main).await.unwrap();
    assert_eq!(status.dropped_stashes.total, 1);
}

#[tokio::test]
async fn deepening_a_shallow_clone_can_put_an_unchanged_branch_on_the_remote() {
    let home = Sandbox::new();
    let source = home.path("source");
    let repo = home.path("clone");
    git(&home.path(""), &["init", "-q", "-b", "main", &source]).await;
    git(&source, &["config", "user.name", "Fixture"]).await;
    git(&source, &["config", "user.email", "fixture@example.com"]).await;
    git(&source, &["commit", "--allow-empty", "-m", "base"]).await;
    git(&source, &["commit", "--allow-empty", "-m", "second"]).await;
    git(&source, &["branch", "older"]).await;
    git(&source, &["commit", "--allow-empty", "-m", "third"]).await;
    git(
        &home.path(""),
        &["clone", "--depth=1", &format!("file://{source}"), &repo],
    )
    .await;
    git(
        &repo,
        &["fetch", "--depth=1", "origin", "older:refs/heads/older"],
    )
    .await;
    let checkout = locate_checkout(&repo).await.unwrap();
    let older = async || {
        read_git_status(&checkout)
            .await
            .unwrap()
            .branches
            .items
            .into_iter()
            .find(|branch| branch.name == "older")
            .unwrap()
            .tip
            .unwrap()
    };
    let before = older().await;
    assert_eq!(before.local_commits, 1);
    let refs = git(&repo, &["show-ref"]).await;
    git(&repo, &["fetch", "--deepen=1"]).await;
    assert_eq!(git(&repo, &["show-ref"]).await, refs);
    assert_eq!(
        git(&repo, &["rev-parse", "--is-shallow-repository"]).await,
        "true"
    );
    let after = older().await;
    assert_eq!(after.local_commits, 0);
    assert!(after.pushed);
}

async fn checkouts_with_data_folders(home: &Sandbox) -> (CheckoutLocation, CheckoutLocation) {
    let (main, linked) = worktree_pair(home).await;
    fs::write(home.path("main/.git/info/exclude"), "data/\n").unwrap();
    for name in ["main", "linked"] {
        fs::create_dir(home.path(&format!("{name}/data"))).unwrap();
        fs::write(home.path(&format!("{name}/data/precious")), name).unwrap();
    }
    (main, linked)
}

fn names_the_mount(outcome: &impl std::fmt::Debug, mount: &str) -> bool {
    format!("{outcome:?}").contains(&format!("A filesystem is mounted at {mount}."))
}

#[tokio::test]
async fn permanent_deletion_refuses_a_mount_in_the_checkout_or_a_worktree() {
    use crate::actions::trash::delete_checkout;
    for name in ["main", "linked"] {
        let home = Sandbox::new();
        let (main, _) = checkouts_with_data_folders(&home).await;
        let reviewed = inspect_checkout(&main, Fetch::NotAllowed, context().cancel)
            .await
            .unwrap();
        let mount = home.path(&format!("{name}/data"));
        Mounts::pretend(&mount, true);

        let review = inspect_checkout(&main, Fetch::NotAllowed, context().cancel)
            .await
            .unwrap();
        let deleted = delete_checkout(
            &main,
            &reviewed.fingerprint,
            true,
            Fetch::NotAllowed,
            &context(),
        )
        .await;

        assert!(names_the_mount(&review.deletion_problem, &mount));
        assert!(names_the_mount(&deleted, &mount), "{deleted:?}");
        for name in ["main", "linked"] {
            assert!(fs::exists(home.path(&format!("{name}/data/precious"))).unwrap());
        }
        Mounts::pretend(&mount, false);
    }
}

#[tokio::test]
async fn removing_a_worktree_refuses_a_mount_before_stashing_its_changes() {
    let home = Sandbox::new();
    let (main, linked) = checkouts_with_data_folders(&home).await;
    fs::write(home.path("linked/new"), "unsaved").unwrap();
    let inspect = || {
        inspect_worktree(
            &main.path,
            &main.common_directory,
            &linked.path,
            context().cancel,
        )
    };
    let reviewed = inspect().await.unwrap().unwrap();
    let mount = home.path("linked/data");
    Mounts::pretend(&mount, true);

    let review = inspect().await;
    let removed = crate::actions::worktree::remove_worktree(
        &Folders {
            roots: vec![home.path("")],
            archive_folder: None,
        },
        &main,
        &linked.path,
        &reviewed.fingerprint,
        false,
        None,
        &context(),
    )
    .await;

    assert!(names_the_mount(&review, &mount), "{review:?}");
    assert!(names_the_mount(&removed, &mount), "{removed:?}");
    assert!(fs::exists(home.path("linked/data/precious")).unwrap());
    assert!(fs::exists(home.path("linked/new")).unwrap());
    Mounts::pretend(&mount, false);
}

#[tokio::test]
async fn emptying_the_trash_keeps_an_item_with_a_mount_until_it_is_unmounted() {
    use crate::actions::trash::{purge_checkout, restore_checkout, trash_checkout};
    for folder in ["checkout", "worktrees/1-linked"] {
        let home = Sandbox::new();
        let trash = home.path("trash");
        let (main, _) = checkouts_with_data_folders(&home).await;
        let trash_main = async || {
            let reviewed = inspect_checkout(&main, Fetch::NotAllowed, context().cancel)
                .await
                .unwrap();
            trash_checkout(&main, &reviewed.fingerprint, false, &trash, &context())
                .await
                .unwrap();
            crate::store::list_trash(&trash).unwrap().pop().unwrap().id
        };
        let purge = async |id: &str| purge_checkout(&trash, &trash, id, &context()).await;
        let id = trash_main().await;
        let mount = format!("{trash}/{id}/{folder}/data");
        Mounts::pretend(&mount, true);

        let kept = purge(&id).await;
        assert!(names_the_mount(&kept, &mount), "{kept:?}");
        assert!(fs::exists(format!("{mount}/precious")).unwrap());

        let restored = restore_checkout(&trash, &id, &context()).await.unwrap();
        assert!(
            matches!(restored, ActionOutcome::Succeeded { .. }),
            "{restored:?}"
        );
        Mounts::pretend(&mount, false);

        let id = trash_main().await;
        let purged = purge(&id).await.unwrap();
        assert!(
            matches!(purged, ActionOutcome::Succeeded { .. }),
            "{purged:?}"
        );
    }
}

#[tokio::test]
async fn removing_a_folder_refuses_a_mount_inside_it_but_still_removes_a_link() {
    let home = Sandbox::new();
    let folder = home.path("folder");
    let link = home.path("link");
    fs::create_dir_all(home.path("folder/data")).unwrap();
    std::os::unix::fs::symlink(&folder, &link).unwrap();
    Mounts::pretend(&home.path("folder/data"), true);

    assert!(crate::store::remove_tree(&folder).await.is_err());
    crate::store::remove_tree(&link).await.unwrap();

    assert!(fs::exists(home.path("folder/data")).unwrap());
    assert!(!fs::exists(&link).unwrap());
    Mounts::pretend(&home.path("folder/data"), false);
}

#[tokio::test]
async fn removing_a_worktree_whose_folder_is_gone_works_behind_a_broken_link() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    fs::create_dir(home.path("disk")).unwrap();
    std::os::unix::fs::symlink(home.path("disk"), home.path("projects")).unwrap();
    let moved = home.path("projects/linked");
    git(&main.path, &["worktree", "move", &linked.path, &moved]).await;
    fs::remove_dir_all(home.path("disk")).unwrap();
    let missing = crate::git::read_linked_worktrees(&main.path, &main.common_directory)
        .await
        .unwrap()
        .pop()
        .unwrap()
        .path;
    fs::remove_file(home.path("projects")).unwrap();
    std::os::unix::fs::symlink(home.path("gone"), home.path("disk")).unwrap();
    let reviewed = inspect_worktree(
        &main.path,
        &main.common_directory,
        &missing,
        context().cancel,
    )
    .await
    .unwrap()
    .unwrap();

    let removed = crate::actions::worktree::remove_worktree(
        &Folders {
            roots: vec![home.path("")],
            archive_folder: None,
        },
        &main,
        &missing,
        &reviewed.fingerprint,
        false,
        None,
        &context(),
    )
    .await
    .unwrap();

    assert!(
        matches!(removed, ActionOutcome::Succeeded { .. }),
        "{removed:?}"
    );
}

#[tokio::test]
async fn emptying_the_trash_gives_up_on_an_item_whose_drive_never_answers() {
    use crate::actions::trash::purge_checkout;
    let home = Sandbox::new();
    let trash = home.path("trash");
    let record = home.path("trash/stalled/item.json");
    fs::create_dir_all(home.path("trash/stalled")).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(&record)
            .status()
            .unwrap()
            .success()
    );
    let (answer, answers) = std::sync::mpsc::channel::<()>();
    let drive = std::thread::spawn(move || {
        let _ = answers.recv_timeout(std::time::Duration::from_secs(5));
        fs::write(record, "{}").unwrap();
    });
    tokio::time::pause();

    let (purged, ()) = tokio::join!(
        async { purge_checkout(&trash, &trash, "stalled", &context()).await },
        async {
            tokio::task::yield_now().await;
            tokio::time::advance(std::time::Duration::from_secs(11)).await;
        }
    );
    drop(answer);
    drive.join().unwrap();

    assert!(
        format!("{purged:?}").contains(crate::silent_drives::NOT_ANSWERING),
        "{purged:?}"
    );
}

#[tokio::test]
async fn stashing_or_discarding_leaves_untracked_files_on_a_mounted_drive() {
    use crate::actions::git_actions::{discard_changes, stash_changes};
    for discarding in [false, true] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        let mount = home.path("main/media/my [drive]");
        fs::create_dir_all(&mount).unwrap();
        fs::write(format!("{mount}/precious"), "kept").unwrap();
        fs::write(home.path("main/new"), "edit").unwrap();
        Mounts::pretend(&main.path, true);
        Mounts::pretend(&mount, true);
        let save = async || {
            if discarding {
                discard_changes(&main, &context()).await
            } else {
                stash_changes(&main, &context()).await
            }
        };

        let refused = save().await;

        assert!(
            format!("{refused:?}").contains(&format!("the drive mounted at {mount}")),
            "{refused:?}"
        );
        assert!(fs::exists(format!("{mount}/precious")).unwrap());
        assert!(fs::exists(home.path("main/new")).unwrap());

        fs::write(home.path("main/.gitignore"), "media/\n").unwrap();
        git(&main.path, &["add", ".gitignore"]).await;
        git(&main.path, &["commit", "-qm", "ignore the drive"]).await;
        let saved = save().await.unwrap();

        assert!(
            matches!(saved, ActionOutcome::Succeeded { .. }),
            "{saved:?}"
        );
        assert!(fs::exists(format!("{mount}/precious")).unwrap());
        assert!(!fs::exists(home.path("main/new")).unwrap());
        Mounts::pretend(&mount, false);
        Mounts::pretend(&main.path, false);
    }
}

#[tokio::test]
async fn stashing_ignores_a_mounted_repo_but_not_an_empty_drive() {
    use crate::actions::git_actions::stash_changes;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let mount = home.path("main/other");
    fs::create_dir(&mount).unwrap();
    fs::write(home.path("main/new"), "edit").unwrap();
    Mounts::pretend(&mount, true);

    let refused = stash_changes(&main, &context()).await;
    assert!(format!("{refused:?}").contains(&mount), "{refused:?}");

    git(&mount, &["init", "-q"]).await;
    fs::write(format!("{mount}/precious"), "kept").unwrap();
    let saved = stash_changes(&main, &context()).await.unwrap();

    assert!(
        matches!(saved, ActionOutcome::Succeeded { .. }),
        "{saved:?}"
    );
    assert!(fs::exists(format!("{mount}/precious")).unwrap());
    Mounts::pretend(&mount, false);
}

#[tokio::test]
async fn staged_files_on_a_mounted_drive_survive_a_stash_discard_or_switch() {
    use crate::actions::git_actions::{discard_changes, stash_changes, switch_branch};
    for action in ["stash", "discard", "switch and stash", "switch and discard"] {
        let home = Sandbox::new();
        let (main, _) = worktree_pair(&home).await;
        git(&main.path, &["branch", "other"]).await;
        let mount = home.path("main/media");
        fs::create_dir(&mount).unwrap();
        fs::write(format!("{mount}/precious"), "kept").unwrap();
        git(&main.path, &["add", "media"]).await;
        Mounts::pretend(&mount, true);
        let run = async || match action {
            "stash" => stash_changes(&main, &context()).await,
            "discard" => discard_changes(&main, &context()).await,
            _ => {
                let discarding = action == "switch and discard";
                switch_branch(&main, "other", !discarding, discarding, &context()).await
            }
        };

        let refused = run().await;

        assert!(
            format!("{refused:?}").contains(&format!("the drive mounted at {mount}")),
            "{action}: {refused:?}"
        );

        git(&main.path, &["rm", "-rq", "--cached", "media"]).await;
        fs::write(home.path("main/.gitignore"), "media/\n").unwrap();
        git(&main.path, &["add", ".gitignore"]).await;
        git(&main.path, &["commit", "-qm", "ignore the drive"]).await;
        git(&main.path, &["branch", "-f", "other"]).await;
        fs::write(home.path("main/.gitignore"), "media/\nedit\n").unwrap();
        let finished = run().await.unwrap();

        assert!(
            matches!(finished, ActionOutcome::Succeeded { .. }),
            "{action}: {finished:?}"
        );
        assert!(fs::exists(format!("{mount}/precious")).unwrap());
        Mounts::pretend(&mount, false);
    }
}

#[tokio::test]
async fn staged_files_recorded_in_another_case_are_still_on_the_drive() {
    use crate::actions::git_actions::stash_changes;
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::create_dir(home.path("main/media")).unwrap();
    fs::write(home.path("main/media/precious"), "kept").unwrap();
    git(&main.path, &["add", "media"]).await;
    let mount = home.path("main/Media");
    Mounts::pretend(&mount, true);

    let refused = stash_changes(&main, &context()).await;

    assert!(
        format!("{refused:?}").contains(&format!("the drive mounted at {mount}")),
        "{refused:?}"
    );
    assert!(fs::exists(home.path("main/media/precious")).unwrap());
    Mounts::pretend(&mount, false);
}
