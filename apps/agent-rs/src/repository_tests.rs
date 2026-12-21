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
    assert_eq!(linked.deleted_branches.total, 0);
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
