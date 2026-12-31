use std::fs;
use std::path::Path;
use std::time::Duration;

use crate::actions::archive::Folders;
use crate::actions::git_actions::{discard_changes, pull_checkout, stash_changes, switch_branch};
use crate::actions::{Context, trash, worktree};
use crate::cancel::Cancel;
use crate::git::{CheckoutLocation, locate_checkout};
use crate::inspect::{Fetch, inspect_checkout, inspect_worktree};
use crate::output::ActionOutput;
use crate::process::GitError;
use crate::protocol::{
    ActionOutcome, ActionResult, Inspection, Operation, RemoteCheck, SizedPath, SkipReason,
    UnpushedBranch, WorktreeInspection,
};
use crate::test_support::{Sandbox, context, git, worktree_pair};

fn paths(entries: &[SizedPath]) -> Vec<&str> {
    let mut paths: Vec<&str> = entries.iter().map(|entry| entry.path.as_str()).collect();

    paths.sort_unstable();
    paths
}

async fn commit_file(checkout: &str, name: &str, content: &str) {
    fs::write(Path::new(checkout).join(name), content).unwrap();
    git(checkout, &["add", "--force", name]).await;
    git(checkout, &["commit", "-m", name]).await;
}

async fn clone(home: &Sandbox, source: &CheckoutLocation) -> CheckoutLocation {
    let path = home.path("clone");

    git(&home.path(""), &["clone", "-q", &source.path, &path]).await;
    git(&path, &["config", "user.name", "Fixture"]).await;
    git(&path, &["config", "user.email", "fixture@example.com"]).await;
    locate_checkout(&path).await.unwrap()
}

async fn inspect(main: &CheckoutLocation, linked: &CheckoutLocation) -> WorktreeInspection {
    inspect_worktree(
        &main.path,
        &main.common_directory,
        &linked.path,
        &Cancel::new(),
    )
    .await
    .unwrap()
    .unwrap()
}

async fn remove(
    home: &Sandbox,
    main: &CheckoutLocation,
    linked: &CheckoutLocation,
    inspection: &WorktreeInspection,
) -> Result<ActionOutcome, GitError> {
    worktree::remove_worktree(
        &Folders {
            roots: vec![home.path("")],
            archive_folder: None,
        },
        main,
        &linked.path,
        &inspection.fingerprint,
        false,
        None,
        &context(),
    )
    .await
}

#[tokio::test]
async fn edits_hidden_from_git_status_are_listed_before_deletion() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    for name in ["assumed", "skipped", "absent", "unmarked"] {
        commit_file(&linked.path, name, "committed").await;
    }
    git(
        &linked.path,
        &["update-index", "--assume-unchanged", "assumed"],
    )
    .await;
    git(
        &linked.path,
        &["update-index", "--skip-worktree", "skipped", "absent"],
    )
    .await;
    fs::write(home.path("linked/assumed"), "local value").unwrap();
    fs::write(home.path("linked/skipped"), "local value").unwrap();
    fs::remove_file(home.path("linked/absent")).unwrap();

    let worktree = inspect(&main, &linked).await;

    assert_eq!(paths(&worktree.ignored.items), ["assumed", "skipped"]);

    let checkout = inspect_checkout(&linked, Fetch::NotAllowed, &Cancel::new())
        .await
        .unwrap();

    assert_eq!(paths(&checkout.ignored.items), ["assumed", "skipped"]);
}

#[tokio::test]
async fn an_inspection_names_everything_a_checkout_would_lose() {
    use crate::actions::{git_actions::delete_branches, stashes::drop_stashes};
    use crate::protocol::{BranchAtCommit, StashAtCommit};

    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    commit_file(&source.path, "tracked", "committed").await;

    let checkout = clone(&home, &source).await;

    fs::write(home.path("clone/tracked"), "in the Trash").unwrap();
    git(&checkout.path, &["stash", "push", "-m", "old idea"]).await;
    let sha = git(&checkout.path, &["rev-parse", "stash"]).await;
    drop_stashes(&checkout, &[StashAtCommit { index: 0, sha }], &context())
        .await
        .unwrap();
    git(&checkout.path, &["branch", "abandoned"]).await;
    let sha = git(&checkout.path, &["rev-parse", "abandoned"]).await;
    delete_branches(
        &checkout,
        &[BranchAtCommit {
            name: "abandoned".into(),
            sha,
        }],
        &context(),
    )
    .await
    .unwrap();
    git(&checkout.path, &["tag", "v1"]).await;
    fs::write(home.path("clone/tracked"), "kept for later").unwrap();
    git(&checkout.path, &["stash", "push", "-m", "new idea"]).await;
    fs::write(home.path("clone/tracked"), "changed").unwrap();
    fs::write(home.path("clone/notes"), "new").unwrap();

    let names = inspect_clone(&checkout).await.names;

    assert_eq!(names.changed.items, ["tracked"]);
    assert_eq!(names.untracked.items, ["notes"]);
    assert_eq!(names.stashes.items, ["On main: new idea"]);
    assert_eq!(names.unpushed_tags.items, ["v1"]);
    assert_eq!(names.deleted_branches.items, ["abandoned"]);
    assert_eq!(names.dropped_stashes.items, ["On main: old idea"]);
    assert!(names.commits_on_no_branch.items.is_empty());
}

#[tokio::test]
async fn a_repository_without_a_remote_names_its_tags_and_commits_on_no_branch() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;

    git(&main.path, &["tag", "-a", "refs/tags/v1", "-m", "notes"]).await;
    git(&main.path, &["switch", "-q", "--detach"]).await;
    commit_file(&main.path, "sketch", "untracked idea").await;
    git(
        &main.path,
        &["update-ref", "refs/remotes/origin/left", "HEAD"],
    )
    .await;
    git(&main.path, &["config", "core.fsyncObjectFiles", "true"]).await;

    let subject = git(&main.path, &["show", "-s", "--format=%h %s"]).await;
    let names = inspect_clone(&main).await.names;

    assert_eq!(names.unpushed_tags.items, ["refs/tags/v1"]);
    assert_eq!(names.commits_on_no_branch.items, [subject]);
}

#[tokio::test]
async fn an_inspection_names_a_commit_that_only_a_stash_holds() {
    use crate::actions::stashes::drop_stashes;
    use crate::protocol::StashAtCommit;

    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    commit_file(&source.path, "tracked", "committed").await;

    let checkout = clone(&home, &source).await;

    git(&checkout.path, &["switch", "-q", "--detach"]).await;
    commit_file(&checkout.path, "sketch", "a loose idea").await;

    let subject = git(&checkout.path, &["show", "-s", "--format=%h %s"]).await;

    fs::write(home.path("clone/tracked"), "more").unwrap();
    git(&checkout.path, &["stash", "push"]).await;
    git(&checkout.path, &["switch", "-q", "main"]).await;

    let sha = git(&checkout.path, &["rev-parse", "stash"]).await;
    let more_than_a_scan_lists = 51;

    for index in 0..more_than_a_scan_lists {
        fs::write(home.path("clone/tracked"), index.to_string()).unwrap();
        git(&checkout.path, &["stash", "push"]).await;
    }

    let stashed = inspect_clone(&checkout).await.names;

    assert_eq!(stashed.commits, 1);
    assert_eq!(stashed.commits_on_no_branch.items, [subject.as_str()]);

    drop_stashes(
        &checkout,
        &[StashAtCommit {
            index: more_than_a_scan_lists,
            sha,
        }],
        &context(),
    )
    .await
    .unwrap();

    let dropped = inspect_clone(&checkout).await.names;

    assert_eq!(dropped.commits, 1);
    assert_eq!(dropped.commits_on_no_branch.items, [subject]);
}

#[tokio::test]
async fn an_inspection_names_every_unpushed_branch() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    commit_file(&checkout.path, "work", "unpushed").await;

    let sha = git(&checkout.path, &["rev-parse", "HEAD"]).await;
    let more_than_a_scan_lists = 201;

    for index in 0..more_than_a_scan_lists {
        let name = format!("refs/heads/idea-{index}");

        git(&checkout.path, &["update-ref", &name, &sha]).await;
    }

    let inspection = inspect_clone(&checkout).await;

    assert_eq!(
        inspection.unpushed_branches.len(),
        more_than_a_scan_lists + 1
    );
    assert_eq!(inspection.unpushed_commits, 1);
}

#[tokio::test]
async fn ignored_files_in_a_new_folder_are_listed_before_a_worktree_is_removed() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, ".gitignore", ".env\nnode_modules/\n").await;
    fs::create_dir_all(home.path("linked/service/node_modules")).unwrap();
    fs::write(home.path("linked/service/node_modules/package"), "").unwrap();
    fs::write(home.path("linked/service/index"), "new").unwrap();
    fs::write(home.path("linked/service/.env"), "secret").unwrap();

    let inspection = inspect(&main, &linked).await;

    assert_eq!(paths(&inspection.ignored.items), ["service/.env"]);

    fs::rename(
        home.path("linked/service/.env"),
        home.path("linked/service/index"),
    )
    .unwrap();

    assert_ne!(
        inspect(&main, &linked).await.fingerprint,
        inspection.fingerprint
    );
}

#[tokio::test]
async fn removing_a_worktree_stashes_changes_and_deletes_the_listed_files() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, ".gitignore", ".env\n").await;
    commit_file(&linked.path, "config", "committed").await;
    git(
        &linked.path,
        &["update-index", "--assume-unchanged", "config"],
    )
    .await;
    fs::write(home.path("linked/config"), "local value").unwrap();
    fs::create_dir(home.path("linked/service")).unwrap();
    fs::write(home.path("linked/service/index"), "new").unwrap();
    fs::write(home.path("linked/service/.env"), "secret").unwrap();

    let inspection = inspect(&main, &linked).await;
    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();

    assert!(
        matches!(
            outcome,
            ActionOutcome::Succeeded {
                result: ActionResult::WorktreeRemoved {
                    stashed_files: 1,
                    deleted_ignored: 2,
                    ..
                }
            }
        ),
        "{outcome:?}"
    );
    assert_eq!(
        git(&main.path, &["show", "stash@{0}^3:service/index"]).await,
        "new"
    );
}

#[tokio::test]
async fn removal_keeps_a_clean_worktree_between_cherry_picks() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    commit_file(&main.path, "shared", "theirs").await;
    commit_file(&main.path, "remaining", "second pick").await;
    commit_file(&linked.path, "shared", "ours").await;
    crate::process::run_git(&linked.path, &["cherry-pick", "main~", "main"])
        .await
        .unwrap_err();
    commit_file(&linked.path, "shared", "resolved").await;

    let inspection = inspect(&main, &linked).await;
    assert_eq!(inspection.changed_files + inspection.untracked_files, 0);
    fs::rename(&linked.path, home.path("offline")).unwrap();
    let missing = inspect(&main, &linked).await;
    let outcome = remove(&home, &main, &linked, &missing).await.unwrap();
    assert!(matches!(outcome, ActionOutcome::Failed { message } if message.contains("Reconnect")));
    fs::rename(home.path("offline"), &linked.path).unwrap();
    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();
    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::OperationInProgress {
                    operation: Operation::CherryPick
                }
            }
        ),
        "{outcome:?}"
    );
    git(&linked.path, &["cherry-pick", "--continue"]).await;
    assert_eq!(
        fs::read_to_string(home.path("linked/remaining")).unwrap(),
        "second pick"
    );
}

#[tokio::test]
async fn removal_keeps_private_worktree_commits_in_trash() {
    for (namespace, missing) in [
        ("worktree", false),
        ("worktree", true),
        ("bisect", false),
        ("rewritten", true),
    ] {
        let home = Sandbox::new();
        let (main, linked) = worktree_pair(&home).await;
        git(&linked.path, &["branch", "CHERRY_PICK_HEAD"]).await;
        commit_file(&linked.path, "work", "only here").await;
        git(
            &linked.path,
            &["update-ref", &format!("refs/{namespace}/temp"), "HEAD"],
        )
        .await;
        git(
            &linked.path,
            &["update-ref", &format!("refs/{namespace}/duplicate"), "HEAD"],
        )
        .await;
        git(&linked.path, &["reset", "--hard", "HEAD~"]).await;
        if missing {
            fs::rename(&linked.path, home.path("offline")).unwrap();
        }
        let inspection = inspect(&main, &linked).await;
        let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();
        assert!(
            matches!(
                outcome,
                ActionOutcome::Succeeded {
                    result: ActionResult::WorktreeRemoved {
                        saved_commits: 1,
                        ..
                    }
                }
            ),
            "{outcome:?}"
        );
        let status = crate::git::read_git_status(&main).await.unwrap();
        let [saved] = status.deleted_branches.items.as_slice() else {
            panic!()
        };
        crate::actions::git_actions::restore_branch(&main, &saved.r#ref, &context())
            .await
            .unwrap();
        assert_eq!(
            git(&main.path, &["show", &format!("{}:work", saved.name)]).await,
            "only here"
        );
    }
}

#[tokio::test]
async fn a_worktree_with_a_paused_rebase_is_kept_with_its_autostashed_edits() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, "first", "first").await;
    commit_file(&linked.path, "second", "second").await;
    fs::write(home.path("linked/first"), "not committed").unwrap();
    git(
        &linked.path,
        &[
            "-c",
            "rebase.autoStash=true",
            "-c",
            "sequence.editor=echo break >>",
            "rebase",
            "--interactive",
            "HEAD~1",
        ],
    )
    .await;

    let inspection = inspect(&main, &linked).await;
    assert_eq!(inspection.changed_files + inspection.untracked_files, 0);
    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();

    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::OperationInProgress {
                    operation: Operation::Rebase
                }
            }
        ),
        "{outcome:?}"
    );

    git(&linked.path, &["rebase", "--continue"]).await;
    assert_eq!(
        fs::read_to_string(home.path("linked/first")).unwrap(),
        "not committed"
    );
}

#[tokio::test]
async fn a_worktree_with_a_paused_squash_merge_is_kept_with_its_autostashed_edits() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, "edited", "committed").await;
    git(&linked.path, &["branch", "other"]).await;
    commit_file(&linked.path, "shared", "ours").await;
    let ours = git(&linked.path, &["rev-parse", "--abbrev-ref", "HEAD"]).await;
    git(&linked.path, &["switch", "-q", "other"]).await;
    commit_file(&linked.path, "shared", "theirs").await;
    git(&linked.path, &["switch", "-q", &ours]).await;
    fs::write(home.path("linked/edited"), "not committed").unwrap();
    crate::process::run_git(&linked.path, &["merge", "--autostash", "--squash", "other"])
        .await
        .unwrap_err();
    git(&linked.path, &["checkout", "HEAD", "--", "shared"]).await;

    let inspection = inspect(&main, &linked).await;
    assert_eq!(inspection.changed_files + inspection.untracked_files, 0);
    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();

    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::OperationInProgress {
                    operation: Operation::Merge
                }
            }
        ),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn a_checkout_with_unique_work_needs_consent_to_delete() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    commit_file(&checkout.path, "work", "unpushed").await;

    let inspection = inspect_checkout(&checkout, Fetch::Allowed, &Cancel::new())
        .await
        .unwrap();
    let outcome = trash::delete_checkout(
        &checkout,
        &inspection.fingerprint,
        false,
        Fetch::Allowed,
        &context(),
    )
    .await
    .unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Skipped {
            reason: SkipReason::UniqueWork
        }
    ));
    assert!(Path::new(&home.path("clone/work")).exists());

    git(
        &checkout.path,
        &["push", "-q", "origin", "HEAD:refs/heads/work"],
    )
    .await;

    let inspection = inspect_checkout(&checkout, Fetch::Allowed, &Cancel::new())
        .await
        .unwrap();
    let outcome = trash::delete_checkout(
        &checkout,
        &inspection.fingerprint,
        false,
        Fetch::Allowed,
        &context(),
    )
    .await
    .unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Succeeded {
            result: ActionResult::Deleted
        }
    ));
    assert!(!Path::new(&checkout.path).exists());
}

async fn inspect_clone(checkout: &CheckoutLocation) -> Inspection {
    inspect_checkout(checkout, Fetch::Allowed, &Cancel::new())
        .await
        .unwrap()
}

async fn delete(
    checkout: &CheckoutLocation,
    inspection: &Inspection,
    discard_unique_work: bool,
) -> ActionOutcome {
    trash::delete_checkout(
        checkout,
        &inspection.fingerprint,
        discard_unique_work,
        Fetch::Allowed,
        &context(),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_commit_its_remote_no_longer_has_needs_consent_to_delete() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(&checkout.path, &["switch", "-q", "-c", "work"]).await;
    commit_file(&checkout.path, "work", "only here").await;
    git(&checkout.path, &["push", "-q", "origin", "work"]).await;
    git(
        &checkout.path,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/main:refs/remotes/origin/main",
        ],
    )
    .await;

    assert!(inspect_clone(&checkout).await.nothing_unique());

    git(&checkout.path, &["switch", "-q", "-c", "published", "main"]).await;
    commit_file(&checkout.path, "published", "still there").await;
    git(&checkout.path, &["push", "-q", "origin", "published"]).await;
    git(&source.path, &["branch", "-D", "work"]).await;

    let inspection = inspect_clone(&checkout).await;
    let outcome = delete(&checkout, &inspection, false).await;

    assert_eq!(inspection.unpushed_commits, 1);
    assert_eq!(
        inspection.unpushed_branches,
        [UnpushedBranch {
            name: "work".into(),
            commits: 1
        }]
    );
    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::UniqueWork
            }
        ),
        "{outcome:?}"
    );
    assert!(Path::new(&checkout.path).exists());
}

#[tokio::test]
async fn a_remote_branch_deleted_after_the_inspection_stops_permanent_deletion() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(&checkout.path, &["switch", "-q", "-c", "work"]).await;
    commit_file(&checkout.path, "work", "pushed").await;
    git(&checkout.path, &["push", "-q", "origin", "work"]).await;
    fs::write(home.path("clone/draft"), "can go").unwrap();

    let inspection = inspect_clone(&checkout).await;

    assert_eq!(inspection.unpushed_commits, 0);
    git(&source.path, &["branch", "-D", "work"]).await;

    let outcome = delete(&checkout, &inspection, true).await;

    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::ChangedSinceInspection
            }
        ),
        "{outcome:?}"
    );
    assert!(Path::new(&home.path("clone/work")).exists());
}

#[tokio::test]
async fn other_unpushed_work_than_was_reviewed_stops_permanent_deletion() {
    for (kind, create) in [("heads", "branch"), ("tags", "tag")] {
        let home = Sandbox::new();
        let (source, _) = worktree_pair(&home).await;
        let checkout = clone(&home, &source).await;

        for name in ["disposable", "important"] {
            git(&checkout.path, &["switch", "-q", "--detach", "main"]).await;
            commit_file(&checkout.path, name, "content").await;
            git(&checkout.path, &[create, name]).await;
        }
        git(&checkout.path, &["switch", "-q", "main"]).await;
        git(&checkout.path, &["push", "-q", "origin", "important"]).await;

        let inspection = inspect_clone(&checkout).await;

        git(&checkout.path, &["push", "-q", "origin", "disposable"]).await;
        git(
            &source.path,
            &["update-ref", "-d", &format!("refs/{kind}/important")],
        )
        .await;

        let outcome = delete(&checkout, &inspection, true).await;

        assert!(
            matches!(
                outcome,
                ActionOutcome::Skipped {
                    reason: SkipReason::ChangedSinceInspection
                }
            ),
            "{kind}: {outcome:?}"
        );
    }
}

#[tokio::test]
async fn a_remote_branch_rewritten_after_the_inspection_stops_permanent_deletion() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(&checkout.path, &["switch", "-q", "-c", "side"]).await;
    commit_file(&checkout.path, "side", "content").await;
    git(&checkout.path, &["switch", "-q", "main"]).await;
    commit_file(&checkout.path, "shared", "content").await;
    git(&checkout.path, &["merge", "-q", "--no-edit", "side"]).await;
    git(&checkout.path, &["branch", "-D", "side"]).await;
    git(
        &checkout.path,
        &["push", "-q", "origin", "main^1:refs/heads/shared"],
    )
    .await;

    let inspection = inspect_clone(&checkout).await;

    git(
        &checkout.path,
        &[
            "push",
            "-q",
            "--force",
            "origin",
            "main^2:refs/heads/shared",
        ],
    )
    .await;

    let unpushed_now = inspect_clone(&checkout).await.unpushed_commits;
    let outcome = delete(&checkout, &inspection, true).await;

    assert_eq!((inspection.unpushed_commits, unpushed_now), (2, 2));
    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::ChangedSinceInspection
            }
        ),
        "{outcome:?}"
    );
    assert!(Path::new(&home.path("clone/shared")).exists());
}

#[tokio::test]
async fn a_tag_its_remote_has_with_other_notes_needs_consent_to_delete() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    git(&source.path, &["tag", "-a", "release", "-m", "first notes"]).await;

    let checkout = clone(&home, &source).await;

    assert!(inspect_clone(&checkout).await.nothing_unique());

    git(
        &checkout.path,
        &["tag", "-f", "-a", "release", "-m", "new notes"],
    )
    .await;

    let inspection = inspect_clone(&checkout).await;
    let outcome = delete(&checkout, &inspection, false).await;

    assert_eq!(inspection.unpushed_tags, 1);
    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::UniqueWork
            }
        ),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn a_pushed_branch_the_checkout_does_not_fetch_is_on_its_remote() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(
        &checkout.path,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/main:refs/remotes/origin/main",
        ],
    )
    .await;
    git(&checkout.path, &["switch", "-q", "-c", "new\u{a0}work"]).await;
    commit_file(&checkout.path, "work", "pushed").await;
    git(&checkout.path, &["push", "-q", "origin", "new\u{a0}work"]).await;

    assert_eq!(inspect_clone(&checkout).await.unpushed_commits, 0);
}

#[tokio::test]
async fn pull_requests_a_checkout_fetches_are_on_its_remote() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(&source.path, &["switch", "-q", "--detach"]).await;
    commit_file(&source.path, "proposal", "content").await;
    git(&source.path, &["update-ref", "refs/pull/1/head", "HEAD"]).await;
    git(
        &checkout.path,
        &[
            "config",
            "--add",
            "remote.origin.fetch",
            "+refs/pull/*/head:refs/remotes/origin/pr/*",
        ],
    )
    .await;

    assert!(inspect_clone(&checkout).await.nothing_unique());
}

#[tokio::test]
async fn an_edit_after_the_inspection_stops_permanent_deletion_but_not_the_trash() {
    for edited in ["tracked", "draft", "notes/idea"] {
        let home = Sandbox::new();
        let (source, _) = worktree_pair(&home).await;

        commit_file(&source.path, ".gitignore", "notes/\n").await;
        commit_file(&source.path, "tracked", "committed").await;

        let checkout = clone(&home, &source).await;
        let file = Path::new(&checkout.path).join(edited);

        fs::create_dir(home.path("clone/notes")).unwrap();
        for name in ["tracked", "draft", "notes/idea"] {
            fs::write(Path::new(&checkout.path).join(name), "reviewed").unwrap();
        }

        let inspection = inspect_clone(&checkout).await;

        fs::write(&file, "rewrites").unwrap();
        fs::File::open(&file)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();

        let deleted = delete(&checkout, &inspection, true).await;

        assert!(
            matches!(
                deleted,
                ActionOutcome::Skipped {
                    reason: SkipReason::ChangedSinceInspection
                }
            ),
            "{edited}: {deleted:?}"
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "rewrites");

        let trashed = trash::trash_checkout(
            &checkout,
            &inspection.fingerprint,
            false,
            &home.path("trash"),
            &context(),
        )
        .await
        .unwrap();

        assert!(
            matches!(
                trashed,
                ActionOutcome::Succeeded {
                    result: ActionResult::Trashed { .. }
                }
            ),
            "{edited}: {trashed:?}"
        );
    }
}

#[tokio::test]
async fn an_ignored_file_edited_after_the_inspection_keeps_its_worktree() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, ".gitignore", ".env\n").await;
    fs::write(home.path("linked/.env"), "reviewed").unwrap();

    let inspection = inspect(&main, &linked).await;

    fs::write(home.path("linked/.env"), "written after the review").unwrap();

    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();

    assert!(
        matches!(
            outcome,
            ActionOutcome::Skipped {
                reason: SkipReason::ChangedSinceInspection
            }
        ),
        "{outcome:?}"
    );
    assert!(Path::new(&home.path("linked/.env")).exists());
}

#[tokio::test]
async fn a_file_saved_while_a_deletion_is_checked_stops_it() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    commit_file(&source.path, "tracked", "same").await;

    let checkout = clone(&home, &source).await;
    let inspection = inspect_checkout(&checkout, Fetch::Allowed, &Cancel::new())
        .await
        .unwrap();

    run_on_read(
        &checkout.path,
        "tracked",
        "if ps -o args= -p $PPID | grep -q -- --ignored; then echo work > saved; fi",
    )
    .await;

    let outcome = trash::delete_checkout(
        &checkout,
        &inspection.fingerprint,
        false,
        Fetch::Allowed,
        &context(),
    )
    .await
    .unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Skipped {
            reason: SkipReason::ChangedSinceInspection
        }
    ));
    assert_eq!(
        fs::read_to_string(home.path("clone/saved")).unwrap(),
        "work\n"
    );
}

#[tokio::test]
async fn pull_and_switch_keep_an_ignored_file_that_git_would_replace() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    commit_file(&source.path, ".gitignore", ".env\n").await;

    let checkout = clone(&home, &source).await;

    git(&source.path, &["switch", "-q", "-c", "example"]).await;
    commit_file(&source.path, ".env", "example").await;
    git(&checkout.path, &["fetch", "-q"]).await;
    git(
        &checkout.path,
        &["branch", "-q", "example", "origin/example"],
    )
    .await;
    git(&source.path, &["switch", "-q", "main"]).await;
    git(&source.path, &["merge", "-q", "example"]).await;
    fs::write(home.path("clone/.env"), "my secret").unwrap();

    let refused = |result: Result<ActionOutcome, GitError>| {
        let Err(GitError::Failed(message)) = result else {
            panic!("{result:?}");
        };

        assert!(message.contains(".env"), "{message}");
        assert_eq!(
            fs::read_to_string(home.path("clone/.env")).unwrap(),
            "my secret"
        );
    };

    refused(pull_checkout(&checkout, &checkout.identity.key(), &context()).await);
    refused(switch_branch(&checkout, "example", false, false, &context()).await);
    assert_eq!(
        git(&checkout.path, &["branch", "--show-current"]).await,
        "main"
    );
}

async fn pull_stopped_once_written(
    checkout: &CheckoutLocation,
    marker: &str,
) -> Result<ActionOutcome, GitError> {
    let cancel = Cancel::new();
    let output = ActionOutput::new();
    let context = Context {
        guard: None,
        cleanup: None,
        cancel: &cancel,
        output: &output,
    };
    let key = checkout.identity.key();
    let (outcome, ()) = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::join!(pull_checkout(checkout, &key, &context), async {
            while !Path::new(marker).exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            cancel.cancel();
        })
    })
    .await
    .unwrap();

    outcome
}

#[tokio::test]
async fn stopping_a_pull_lets_git_finish_writing_files() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    commit_file(&source.path, "slow", "content").await;
    fs::write(
        home.path("clone/.git/info/attributes"),
        "slow filter=slow\n",
    )
    .unwrap();
    git(
        &checkout.path,
        &[
            "config",
            "filter.slow.smudge",
            "touch ../writing; sleep 1; cat",
        ],
    )
    .await;

    let outcome = pull_stopped_once_written(&checkout, &home.path("writing")).await;

    assert!(matches!(
        outcome,
        Ok(ActionOutcome::Succeeded {
            result: ActionResult::FastForwarded { commits: 1 }
        })
    ));
    assert_eq!(git(&checkout.path, &["status", "--porcelain"]).await, "");
}

#[tokio::test]
async fn switching_branches_keeps_changes_in_a_stash() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;

    commit_file(&main.path, "tracked", "committed").await;
    git(&main.path, &["branch", "next"]).await;
    fs::write(home.path("main/tracked"), "changed").unwrap();

    assert!(matches!(
        switch_branch(&main, "next", false, false, &context())
            .await
            .unwrap(),
        ActionOutcome::Skipped {
            reason: SkipReason::UncommittedChanges { files: 1 }
        }
    ));

    let outcome = switch_branch(&main, "next", true, false, &context())
        .await
        .unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Succeeded {
            result: ActionResult::Switched {
                stashed_files: 1,
                discarded_files: 0,
                ..
            }
        }
    ));
    assert_eq!(git(&main.path, &["branch", "--show-current"]).await, "next");
    assert_eq!(
        git(&main.path, &["show", "stash@{0}:tracked"]).await,
        "changed"
    );
}

#[tokio::test]
async fn a_switch_that_fails_says_where_the_changes_went() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;

    commit_file(&main.path, "tracked", "committed").await;
    git(&main.path, &["switch", "-q", "-c", "next"]).await;
    commit_file(&main.path, "added", "on next").await;
    git(&main.path, &["switch", "-q", "main"]).await;
    fs::write(home.path("main/added"), "in the way").unwrap();

    for (discard, place) in [(false, "a new stash"), (true, "the Trash")] {
        fs::write(home.path("main/tracked"), "changed").unwrap();

        let outcome = switch_branch(&main, "next", !discard, discard, &context()).await;

        assert!(
            matches!(&outcome, Ok(ActionOutcome::Failed { message }) if message.contains(place) && message.contains("untracked")),
            "{outcome:?}"
        );
        assert_eq!(git(&main.path, &["branch", "--show-current"]).await, "main");
        if !discard {
            assert_eq!(
                git(&main.path, &["show", "stash@{0}:tracked"]).await,
                "changed"
            );
        }
    }
}

#[tokio::test]
async fn a_worktree_that_cannot_be_removed_says_where_its_changes_went() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, ".gitignore", "locked/\n").await;
    fs::write(home.path("linked/.gitignore"), "locked/\nmore\n").unwrap();
    fs::create_dir(home.path("linked/locked")).unwrap();
    fs::write(home.path("linked/locked/file"), "").unwrap();
    fs::set_permissions(
        home.path("linked/locked"),
        fs::Permissions::from_mode(0o500),
    )
    .unwrap();

    let inspection = inspect(&main, &linked).await;
    let outcome = remove(&home, &main, &linked, &inspection).await;

    fs::set_permissions(
        home.path("linked/locked"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    assert!(
        matches!(&outcome, Ok(ActionOutcome::Failed { message }) if message.contains("a new stash") && message.contains("denied")),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn a_stash_that_fails_after_saving_says_where_the_changes_went() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    git(&main.path, &["branch", "next"]).await;
    for checkout in ["main", "linked"] {
        fs::create_dir(home.path(&format!("{checkout}/locked"))).unwrap();
        commit_file(&home.path(checkout), "locked/file", "committed").await;
        fs::write(home.path(&format!("{checkout}/locked/file")), "changed").unwrap();
    }
    let inspection = inspect(&main, &linked).await;
    let lock = |mode| {
        for checkout in ["main", "linked"] {
            fs::set_permissions(
                home.path(&format!("{checkout}/locked")),
                fs::Permissions::from_mode(mode),
            )
            .unwrap();
        }
    };

    lock(0o500);
    let outcomes = [
        switch_branch(&main, "next", true, false, &context()).await,
        switch_branch(&main, "next", false, true, &context()).await,
        stash_changes(&main, &context()).await,
        discard_changes(&main, &context()).await,
        remove(&home, &main, &linked, &inspection).await,
    ];
    lock(0o700);

    for outcome in outcomes {
        assert!(
            matches!(&outcome, Ok(ActionOutcome::Failed { message }) if message.contains("a new stash") && message.contains("denied")),
            "{outcome:?}"
        );
    }
}

#[tokio::test]
async fn discard_reports_a_nested_repo_left_beside_a_saved_file() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    git(&main.path, &["init", "-q", "nested"]).await;
    fs::write(home.path("main/nested/keep"), "kept").unwrap();
    fs::write(home.path("main/notes"), "to trash").unwrap();

    let result = discard_changes(&main, &context()).await.unwrap();
    assert!(
        matches!(&result, ActionOutcome::Failed { message } if message.contains("nested") && message.contains("Trash")),
        "{result:?}"
    );
    assert_eq!(
        fs::read_to_string(home.path("main/nested/keep")).unwrap(),
        "kept"
    );
    assert!(!Path::new(&home.path("main/notes")).exists());
    assert_eq!(
        crate::git::read_git_status(&main)
            .await
            .unwrap()
            .dropped_stashes
            .total,
        1
    );
}

#[tokio::test]
async fn a_switch_lists_the_replacement_inside_an_untracked_folder_and_keeps_its_sibling() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    fs::create_dir(home.path("main/src")).unwrap();
    commit_file(&main.path, "src/file", "committed").await;
    git(&main.path, &["branch", "next"]).await;
    git(&main.path, &["rm", "--cached", "src/file"]).await;
    fs::write(home.path("main/src/file"), "replacement").unwrap();
    fs::write(home.path("main/src/other"), "kept").unwrap();
    fs::create_dir(home.path("main/unrelated")).unwrap();
    fs::write(home.path("main/unrelated/file"), "also kept").unwrap();
    let status = crate::git::read_git_status(&main).await.unwrap();
    assert_eq!(
        status.untracked.items,
        ["src/file", "src/other", "unrelated/"]
    );
    let outcome = switch_branch(&main, "next", false, true, &context())
        .await
        .unwrap();
    assert!(
        matches!(outcome, ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
    assert_eq!(
        fs::read_to_string(home.path("main/src/other")).unwrap(),
        "kept"
    );
    assert_eq!(
        fs::read_to_string(home.path("main/src/file")).unwrap(),
        "committed"
    );
    let status = crate::git::read_git_status(&main).await.unwrap();
    let saved = &status.dropped_stashes.items[0];
    assert_eq!(
        git(&main.path, &["show", &format!("{}:src/file", saved.sha)]).await,
        "replacement"
    );
}

#[tokio::test]
async fn a_change_git_cannot_stash_is_not_reported_as_stashed() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;

    git(
        &main.path,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "-q",
            "./",
            "module",
        ],
    )
    .await;
    git(&main.path, &["commit", "-m", "module"]).await;
    git(&main.path, &["branch", "next"]).await;
    fs::write(home.path("main/module/.gitmodules"), "changed").unwrap();
    let discard = switch_branch(&main, "next", false, true, &context())
        .await
        .unwrap();
    assert!(
        matches!(discard, ActionOutcome::Failed { .. }),
        "{discard:?}"
    );
    fs::write(home.path("main/another"), "changed").unwrap();
    git(&main.path, &["add", "another"]).await;
    let partial = switch_branch(&main, "next", false, true, &context())
        .await
        .unwrap();
    assert!(
        matches!(&partial, ActionOutcome::Failed { message } if message.contains("module") && message.contains("Trash")),
        "{partial:?}"
    );
    assert_eq!(git(&main.path, &["branch", "--show-current"]).await, "main");

    git(&home.path("main/module"), &["add", "--intent-to-add", "."]).await;
    let stashed = stash_changes(&main, &context()).await.unwrap();

    assert!(
        matches!(stashed, ActionOutcome::Failed { .. }),
        "{stashed:?}"
    );

    let switched = switch_branch(&main, "next", true, false, &context())
        .await
        .unwrap();

    assert!(
        matches!(
            switched,
            ActionOutcome::Succeeded {
                result: ActionResult::Switched {
                    stashed_files: 0,
                    ..
                }
            }
        ),
        "{switched:?}"
    );
}

#[tokio::test]
async fn removing_a_worktree_needs_a_fresh_look_after_a_hidden_edit() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, "config", "committed").await;

    let inspection = inspect(&main, &linked).await;

    git(&linked.path, &["update-index", "--skip-worktree", "config"]).await;
    fs::write(home.path("linked/config"), "local value").unwrap();

    let outcome = remove(&home, &main, &linked, &inspection).await.unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Skipped {
            reason: SkipReason::ChangedSinceInspection
        }
    ));
    assert_eq!(
        fs::read_to_string(home.path("linked/config")).unwrap(),
        "local value"
    );
}

async fn run_on_read(checkout: &str, tracked: &str, script: &str) {
    let attributes = git(
        checkout,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "info/attributes",
        ],
    )
    .await;

    fs::create_dir_all(Path::new(&attributes).parent().unwrap()).unwrap();
    fs::write(attributes, format!("{tracked} filter=script\n")).unwrap();
    git(
        checkout,
        &[
            "config",
            "filter.script.clean",
            &format!("{script}; exec cat"),
        ],
    )
    .await;
    fs::File::open(Path::new(checkout).join(tracked))
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH)
        .unwrap();
}

async fn remove_while_saving(home: &Sandbox, reviewed: Option<&str>, save: &str) -> ActionOutcome {
    let (main, linked) = worktree_pair(home).await;

    commit_file(&linked.path, ".gitignore", ".env\nnode_modules/\n").await;
    commit_file(&linked.path, "tracked", "committed").await;
    commit_file(&linked.path, "settings", "committed").await;
    git(
        &linked.path,
        &["update-index", "--skip-worktree", "settings"],
    )
    .await;
    if let Some(file) = reviewed {
        fs::write(Path::new(&linked.path).join(file), "reviewed").unwrap();
    }
    fs::write(home.path("linked/tracked"), "changed").unwrap();

    let inspection = inspect(&main, &linked).await;

    run_on_read(
        &linked.path,
        "tracked",
        &format!("if ps -o args= -p $PPID | grep -q update-index; then {save}; fi"),
    )
    .await;

    remove(home, &main, &linked, &inspection).await.unwrap()
}

#[tokio::test]
async fn a_cherry_pick_started_while_stashing_keeps_the_worktree() {
    let home = Sandbox::new();
    let start =
        "cd ../main/.git/worktrees/linked && mkdir -p sequencer && echo pick > sequencer/todo";
    let outcome = remove_while_saving(&home, None, start).await;
    assert!(
        matches!(outcome, ActionOutcome::Failed { ref message } if message.contains("changed during cleanup")),
        "{outcome:?}"
    );
    assert!(Path::new(&home.path("linked/.git")).is_file());
    assert!(Path::new(&home.path("main/.git/worktrees/linked/sequencer/todo")).is_file());
}

#[tokio::test]
async fn a_file_git_does_not_stash_stops_a_removal_when_it_is_saved_meanwhile() {
    for (reviewed, saved) in [
        (None, ".env"),
        (Some(".env"), ".env"),
        (Some("settings"), "settings"),
    ] {
        let home = Sandbox::new();
        let outcome = remove_while_saving(&home, reviewed, &format!("echo secret > {saved}")).await;

        assert!(
            matches!(outcome, ActionOutcome::Failed { .. }),
            "{saved}: {outcome:?}"
        );
        assert_eq!(
            fs::read_to_string(Path::new(&home.path("linked")).join(saved)).unwrap(),
            "secret\n"
        );
    }
}

#[tokio::test]
async fn a_cache_written_while_a_worktree_is_removed_does_not_stop_it() {
    let home = Sandbox::new();
    let outcome =
        remove_while_saving(&home, None, "mkdir node_modules; touch node_modules/new").await;

    assert!(
        matches!(outcome, ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn removing_a_worktree_runs_nothing_in_another_repository() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;
    let inspection = inspect(&main, &linked).await;
    let other = clone(&home, &main).await;

    commit_file(&other.path, "tracked", "committed").await;
    run_on_read(&other.path, "tracked", "touch ../ran").await;

    let outcome = remove(&home, &main, &other, &inspection).await.unwrap();

    assert!(matches!(
        outcome,
        ActionOutcome::Skipped {
            reason: SkipReason::NoSuchWorktree
        }
    ));
    assert!(!Path::new(&home.path("ran")).exists());
}

#[tokio::test]
async fn an_edit_a_stash_would_lose_stops_it() {
    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;

    commit_file(&main.path, "config", "committed").await;
    commit_file(&main.path, "tracked", "committed").await;
    git(&main.path, &["branch", "next"]).await;
    git(
        &main.path,
        &["update-index", "--assume-unchanged", "config"],
    )
    .await;
    fs::write(home.path("main/config"), "local value").unwrap();
    fs::write(home.path("main/tracked"), "changed").unwrap();

    for result in [
        stash_changes(&main, &context()).await,
        discard_changes(&main, &context()).await,
        switch_branch(&main, "next", true, false, &context()).await,
        switch_branch(&main, "next", false, true, &context()).await,
    ] {
        let Err(GitError::Failed(message)) = result else {
            panic!("{result:?}");
        };

        assert!(message.contains("config"), "{message}");
        assert_eq!(
            fs::read_to_string(home.path("main/config")).unwrap(),
            "local value"
        );
    }
}

#[tokio::test]
async fn a_file_where_git_puts_a_tracked_file_back_stops_a_worktree_removal() {
    let home = Sandbox::new();
    let (main, linked) = worktree_pair(&home).await;

    commit_file(&linked.path, ".gitignore", "*.env\n").await;
    commit_file(&linked.path, "plan", "committed").await;
    fs::remove_file(home.path("linked/plan")).unwrap();
    fs::create_dir(home.path("linked/plan")).unwrap();
    fs::write(home.path("linked/plan/local.env"), "only copy").unwrap();

    let inspection = inspect(&main, &linked).await;
    let outcome = remove(&home, &main, &linked, &inspection).await;

    assert!(
        matches!(&outcome, Err(GitError::Failed(message)) if message.contains("plan/local.env")),
        "{outcome:?}"
    );
    assert_eq!(
        fs::read_to_string(home.path("linked/plan/local.env")).unwrap(),
        "only copy"
    );
    assert_eq!(git(&main.path, &["stash", "list"]).await, "");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn an_edit_in_a_file_with_a_non_utf8_name_stops_a_stash_that_would_lose_it() {
    use std::os::unix::ffi::OsStrExt;

    let home = Sandbox::new();
    let (main, _) = worktree_pair(&home).await;
    let name = std::ffi::OsStr::from_bytes(b"config-\xff");
    let file = Path::new(&main.path).join(name);

    fs::write(&file, "committed").unwrap();
    git(&main.path, &["add", "--all"]).await;
    git(&main.path, &["commit", "-m", "config"]).await;
    commit_file(&main.path, "tracked", "committed").await;
    assert!(
        std::process::Command::new("git")
            .current_dir(&main.path)
            .args(["update-index", "--assume-unchanged"])
            .arg(name)
            .status()
            .unwrap()
            .success()
    );
    fs::write(&file, "local value").unwrap();
    fs::write(home.path("main/tracked"), "changed").unwrap();

    let result = stash_changes(&main, &context()).await;

    assert!(matches!(result, Err(GitError::Failed(_))), "{result:?}");
    assert_eq!(fs::read_to_string(&file).unwrap(), "local value");
}

#[tokio::test]
async fn a_pull_stopped_before_it_merges_changes_nothing() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;

    commit_file(&source.path, "tracked", "committed").await;

    let checkout = clone(&home, &source).await;

    commit_file(&source.path, "new", "content").await;
    run_on_read(
        &checkout.path,
        "tracked",
        "if [ -e .git/FETCH_HEAD ]; then touch ../fetched; sleep 1; fi",
    )
    .await;

    let outcome = pull_stopped_once_written(&checkout, &home.path("fetched")).await;

    assert!(matches!(outcome, Err(GitError::Interrupted)), "{outcome:?}");
    assert!(!Path::new(&home.path("clone/new")).exists());
}

#[tokio::test]
async fn a_checkout_is_not_safe_to_delete_when_a_remote_cannot_be_asked() {
    let home = Sandbox::new();
    let (source, _) = worktree_pair(&home).await;
    let checkout = clone(&home, &source).await;

    git(
        &checkout.path,
        &["remote", "add", "gone", &home.path("missing")],
    )
    .await;
    git(
        &checkout.path,
        &["config", "remote.gone.skipFetchAll", "true"],
    )
    .await;

    let inspection = inspect_clone(&checkout).await;

    assert!(
        matches!(inspection.remote, RemoteCheck::Unreachable { .. }),
        "{inspection:?}"
    );
    assert!(!inspection.nothing_unique());
}
