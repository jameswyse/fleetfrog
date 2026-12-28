#[expect(dead_code, reason = "other tests use the rest of the agent fixture")]
mod support;

use serde_json::{Value, json};
use support::World;

const MAIN: &str = "Projects/orchard";
const TREE: &str = "Projects/試験";

async fn start(linked: bool) -> World {
    let mut world = World::new_in(std::path::Path::new("/var/tmp")).await;
    world.collect(&[]);
    world.program("docker", "#!/bin/sh\nexit 1\n");
    world.git("remote", &["init", "--bare", "-b", "main"]);
    world.repository(MAIN, Some(&world.text_path("remote")));
    world.write("Projects/orchard/.gitignore", "target/\n.env\n*.log\n", 0);
    world.git(MAIN, &["add", "."]);
    world.git(MAIN, &["commit", "-m", "ignore"]);
    world.git(MAIN, &["push", "-u", "origin", "main"]);
    if linked {
        world.git(MAIN, &["worktree", "add", "-b", "topic", "../試験"]);
        world.git(TREE, &["commit", "--allow-empty", "-m", "local"]);
    }
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.start();
    world
        .until("first discovery", |state| {
            state.reports.iter().any(|r| r["_tag"] == "Discovery")
        })
        .await;
    world
}

async fn measure(world: &World, folder: &str) -> Value {
    let n = world.state().disk_use.len();
    world.send(json!({"_tag":"MeasureDiskUse","requestId":format!("scan-{n}")}));
    world
        .until("disk measurement", |s| s.disk_use.len() > n)
        .await;
    let report = &world.state().disk_use[n];
    let copies = report["use"]["checkouts"]
        .as_array()
        .unwrap_or_else(|| panic!("{report}"));
    let copy = copies
        .iter()
        .find(|c| c["path"] == world.text_path(folder))
        .unwrap_or_else(|| panic!("{copies:?}"));
    assert!(copy["cleanup"].is_object(), "{copy}");
    copy["cleanup"].clone()
}

async fn inspect(world: &World, linked: bool) -> Value {
    let n = world.state().inspections.len();
    world.send(json!({"_tag":"Inspect","requestId":format!("check-{n}"),"path":world.path(MAIN),"worktree":linked.then(||world.path(TREE))}));
    world.until("inspection", |s| s.inspections.len() > n).await;
    let report = &world.state().inspections[n];
    assert!(report["inspection"]["fingerprint"].is_string(), "{report}");
    report["inspection"]["fingerprint"].clone()
}

async fn run(world: &World, target: &Value, request: &Value) -> Value {
    let n = world.state().outcomes.len();
    world.send(
        json!({"_tag":"RunCleanup","runId":format!("run-{n}"),"target":target,"request":request}),
    );
    world
        .until("cleanup result", |s| s.outcomes.len() > n)
        .await;
    world.state().outcomes[n].clone()
}

async fn refused(world: &World, target: &Value, request: &Value, reason: &str) {
    let outcome = run(world, target, request).await;
    assert!(outcome.to_string().contains(reason), "{outcome}");
    assert!(world.path(MAIN).is_dir());
    if request["_tag"] == "RemoveWorktree" {
        assert!(world.path(TREE).is_dir());
    }
}

fn remove(world: &World, fingerprint: Value) -> Value {
    json!({"_tag":"RemoveWorktree","path":world.path(MAIN),"worktree":world.path(TREE),"fingerprint":fingerprint,"deleteBranch":null,"discardChanges":false})
}

#[tokio::test]
async fn leaves_local_branches_and_stashes_in_the_clone_and_removes_ignored_build_output() {
    let mut world = start(true).await;
    world.write("Projects/orchard/save", "shared", 0);
    world.git(MAIN, &["stash", "-u"]);
    world.write("Projects/試験/target/build", "build", 0);
    world.write("Projects/試験/project/target/build", "nested", 0);
    world.git(
        TREE,
        &["commit", "--amend", "--allow-empty", "-m", "amended"],
    );
    let target = measure(&world, TREE).await;
    let request = remove(&world, inspect(&world, true).await);
    let mut unsafe_request = request.clone();
    unsafe_request["discardChanges"] = json!(true);
    refused(&world, &target, &unsafe_request, "discard").await;
    world.write("Projects/試験/.env", "keep", 0);
    refused(&world, &target, &request, ".env").await;
    std::fs::rename(
        world.path("Projects/試験/.env"),
        world.path("Projects/試験/new"),
    )
    .unwrap();
    refused(&world, &target, &request, "untracked").await;
    std::fs::rename(world.path("Projects/試験/new"), world.path("saved")).unwrap();
    let mut job = tokio::process::Command::new("sleep")
        .arg("60")
        .current_dir(world.path("Projects/試験/target"))
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    refused(&world, &target, &request, "process").await;
    job.kill().await.unwrap();
    let result = run(&world, &target, &request).await;
    assert_eq!(result["result"]["_tag"], "WorktreeRemoved", "{result}");
    assert!(!world.path(TREE).exists());
    world.git(MAIN, &["rev-parse", "--verify", "topic"]);
    world.git(MAIN, &["rev-parse", "--verify", "refs/stash"]);
    world.stop().await;
}

#[tokio::test]
async fn protects_a_detached_commit_and_checks_for_replacement_folders() {
    let mut world = start(true).await;
    let first = measure(&world, TREE).await;
    world.git(TREE, &["switch", "--detach"]);
    world.git(TREE, &["commit", "--allow-empty", "-m", "detached"]);
    let request = remove(&world, inspect(&world, true).await);
    refused(&world, &first, &request, "branch or commit").await;
    let detached = measure(&world, TREE).await;
    refused(&world, &detached, &request, "holds some commits").await;
    world.git(TREE, &["update-ref", "refs/worktree/local", "HEAD"]);
    world.git(TREE, &["switch", "topic"]);
    let request = remove(&world, inspect(&world, true).await);
    refused(&world, &first, &request, "holds some commits").await;
    world.git(TREE, &["update-ref", "-d", "refs/worktree/local"]);
    let request = remove(&world, inspect(&world, true).await);
    refused(&world, &first, &request, "holds some commits").await;
    world.git(TREE, &["reflog", "delete", "HEAD@{1}"]);
    let request = remove(&world, inspect(&world, true).await);
    refused(&world, &first, &request, "reflog").await;
    std::fs::rename(world.path(TREE), world.path("moved")).unwrap();
    world.git(MAIN, &["clone", ".", "../試験"]);
    refused(&world, &first, &request, "folder or repository").await;
    world.stop().await;
}

#[tokio::test]
async fn a_clone_must_have_everything_pushed_and_no_stashes() {
    let mut world = start(false).await;
    let target = measure(&world, MAIN).await;
    let request = json!({"_tag":"Archive","path":world.path(MAIN)});
    world.git(MAIN, &["update-index", "--assume-unchanged", ".gitignore"]);
    world.write("Projects/orchard/.gitignore", "pending", 0);
    refused(&world, &target, &request, ".gitignore").await;
    world.git(
        MAIN,
        &["update-index", "--no-assume-unchanged", ".gitignore"],
    );
    world.git(MAIN, &["restore", ".gitignore"]);
    world.write(
        "Projects/orchard/.git/sequencer/todo",
        "pick 1234567 next",
        0,
    );
    refused(&world, &target, &request, "operation").await;
    std::fs::rename(
        world.path("Projects/orchard/.git/sequencer"),
        world.path("saved-operation"),
    )
    .unwrap();
    world.git(MAIN, &["switch", "-c", "local"]);
    world.git(MAIN, &["commit", "--allow-empty", "-m", "unique"]);
    world.git(MAIN, &["switch", "main"]);
    refused(&world, &target, &request, "unpushed").await;
    world.git(MAIN, &["push", "origin", "local"]);
    world.write("Projects/orchard/save", "pending", 0);
    world.git(MAIN, &["stash", "-u"]);
    refused(&world, &target, &request, "stashes").await;
    world.git(MAIN, &["stash", "drop"]);
    world.write("Projects/orchard/project/target/build", "nested", 0);
    let result = run(&world, &target, &request).await;
    assert_eq!(result["result"]["_tag"], "Archived", "{result}");
    assert!(!world.path(MAIN).exists());
    world.stop().await;
}

#[tokio::test]
async fn rechecks_ignored_files_on_trash_and_permanent_deletion() {
    for action in ["Trash", "Delete"] {
        let mut world = start(false).await;
        world.write("Projects/orchard/project/target/build", "nested", 0);
        let target = measure(&world, MAIN).await;
        let fingerprint = inspect(&world, false).await;
        let mut request = json!({"_tag":action,"path":world.path(MAIN),"fingerprint":fingerprint});
        request[if action == "Trash" {
            "removeCaches"
        } else {
            "discardUniqueWork"
        }] = json!(false);
        world.write("Projects/orchard/important.log", "keep", 0);
        refused(&world, &target, &request, "important.log").await;
        std::fs::rename(
            world.path("Projects/orchard/important.log"),
            world.path("kept"),
        )
        .unwrap();
        let result = run(&world, &target, &request).await;
        assert_eq!(result["_tag"], "Succeeded", "{result}");
        assert!(!world.path(MAIN).exists());
        world.stop().await;
    }
}

#[tokio::test]
async fn refuses_the_same_repository_cloned_again_at_the_measured_path() {
    let mut world = start(false).await;
    let target = measure(&world, MAIN).await;
    std::fs::rename(world.path(MAIN), world.path("previous")).unwrap();
    world.git(
        "Projects",
        &["clone", &world.text_path("remote"), "orchard"],
    );
    let request = json!({"_tag":"Archive","path":world.path(MAIN)});
    refused(&world, &target, &request, "folder or repository").await;
    world.stop().await;
}

#[tokio::test]
async fn a_remote_inside_the_checkout_is_not_an_independent_copy() {
    let mut world = start(false).await;
    world.git(MAIN, &["remote", "add", "self", "."]);
    world.git(MAIN, &["commit", "--allow-empty", "-m", "only here"]);
    let target = measure(&world, MAIN).await;
    let request = json!({"_tag":"Delete","path":world.path(MAIN),"fingerprint":inspect(&world,false).await,"discardUniqueWork":false});
    refused(&world, &target, &request, "remote points inside").await;
    std::fs::create_dir(world.path("alias")).unwrap();
    std::os::unix::fs::symlink(
        world.path("Projects/orchard/.git"),
        world.path("alias/.git"),
    )
    .unwrap();
    world.git(MAIN, &["remote", "set-url", "self", "../../alias"]);
    let request = json!({"_tag":"Delete","path":world.path(MAIN),"fingerprint":inspect(&world,false).await,"discardUniqueWork":false});
    refused(&world, &target, &request, "remote points inside").await;
    world.stop().await;
}

#[tokio::test]
async fn a_shared_backup_borrows_objects_that_deletion_would_remove() {
    let mut world = start(false).await;
    world.git(MAIN, &["commit", "--allow-empty", "-m", "only here"]);
    world.git(MAIN, &["clone", "--bare", "--shared", ".", "../../backup"]);
    world.git(MAIN, &["remote", "add", "backup", "../../backup"]);
    let target = measure(&world, MAIN).await;
    let request = json!({"_tag":"Delete","path":world.path(MAIN),"fingerprint":inspect(&world,false).await,"discardUniqueWork":false});
    refused(&world, &target, &request, "borrows").await;
    world.git("backup", &["cat-file", "-e", "HEAD^{commit}"]);
    world.stop().await;
}
