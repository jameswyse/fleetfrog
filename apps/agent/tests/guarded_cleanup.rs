#[expect(dead_code, reason = "other tests use the rest of the agent fixture")]
mod support;

use serde_json::{Value, json};
use support::World;

const MAIN: &str = "Projects/orchard";
const TREE: &str = "Projects/試験";

async fn start(linked: bool) -> World {
    start_with(linked, |_| {}).await
}

async fn start_with(linked: bool, prepare: impl Fn(&World)) -> World {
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
    prepare(&world);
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
    measured_copy(world, folder).await["cleanup"].clone()
}

async fn measured_copy(world: &World, folder: &str) -> Value {
    let n = world.state().disk_use.len();
    world.send(
        json!({"_tag":"MeasureDiskUse","requestId":format!("scan-{n}"),"repositoriesOnly":true}),
    );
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
    copy.clone()
}

async fn inspect(world: &World, linked: bool) -> Value {
    inspection(world, linked).await["fingerprint"].clone()
}

async fn inspection(world: &World, linked: bool) -> Value {
    let n = world.state().inspections.len();
    world.send(json!({"_tag":"Inspect","requestId":format!("check-{n}"),"path":world.path(MAIN),"worktree":linked.then(||world.path(TREE))}));
    world.until("inspection", |s| s.inspections.len() > n).await;
    let report = &world.state().inspections[n];
    assert!(report["inspection"]["fingerprint"].is_string(), "{report}");
    report["inspection"].clone()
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

async fn remove_with_ignored_cache_files(folder: &str) {
    let linked = folder == TREE;
    let mut world = start(linked).await;
    world.write(
        "Projects/orchard/.git/info/exclude",
        ".DS_Store\n*.tsbuildinfo\n",
        0,
    );
    world.write(&format!("{folder}/.DS_Store"), "metadata", 0);
    world.write(&format!("{folder}/tsconfig.tsbuildinfo"), "build", 0);
    let target = measure(&world, folder).await;
    let report = inspection(&world, linked).await;
    assert_eq!(report["ignored"]["total"], 0, "{report}");
    let fingerprint = report["fingerprint"].clone();
    let request = if linked {
        remove(&world, fingerprint)
    } else {
        json!({"_tag":"Trash","path":world.path(MAIN),"fingerprint":fingerprint,"removeCaches":false})
    };
    let outcome = run(&world, &target, &request).await;
    assert_eq!(outcome["_tag"], "Succeeded", "{outcome}");
    assert!(!world.path(folder).exists());
    world.stop().await;
}

#[tokio::test]
async fn removes_a_worktree_with_ignored_cache_files() {
    remove_with_ignored_cache_files(TREE).await;
}

#[tokio::test]
async fn trashes_a_main_copy_with_ignored_cache_files() {
    remove_with_ignored_cache_files(MAIN).await;
}

#[tokio::test]
async fn keeps_ignored_local_files_and_links_but_allows_pnpm_directories() {
    let mut world = start(true).await;
    world.write(
        "Projects/orchard/.git/info/exclude",
        "build\ntarget\nnode_modules\n.pnpm/\n*.pyc\n*.tsbuildinfo\n",
        0,
    );
    world.write("saved/note", "keep", 0);
    let target = measure(&world, TREE).await;
    for name in [
        ".env",
        ".env.tsbuildinfo",
        "local_tool.pyc",
        "build",
        "target",
        "node_modules",
    ] {
        let path = world.path(&format!("{TREE}/{name}"));
        if name == "node_modules" {
            std::os::unix::fs::symlink(world.path("saved"), &path).unwrap();
        } else {
            std::fs::write(&path, "keep").unwrap();
        }
        let report = inspection(&world, true).await;
        assert_eq!(report["ignored"]["items"][0]["path"], name, "{report}");
        refused(
            &world,
            &target,
            &remove(&world, report["fingerprint"].clone()),
            name,
        )
        .await;
        std::fs::rename(path, world.path(name)).unwrap();
    }
    world.write("Projects/試験/apps/agent/.pnpm/package", "dependency", 0);
    let target = measure(&world, TREE).await;
    let report = inspection(&world, true).await;
    assert_eq!(report["ignored"]["total"], 0, "{report}");
    let outcome = run(
        &world,
        &target,
        &remove(&world, report["fingerprint"].clone()),
    )
    .await;
    assert_eq!(outcome["result"]["_tag"], "WorktreeRemoved", "{outcome}");
    assert_eq!(
        std::fs::read_to_string(world.path("saved/note")).unwrap(),
        "keep"
    );
    world.stop().await;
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

#[tokio::test]
async fn clears_only_reviewed_ignored_build_folders_and_keeps_the_checkout() {
    let mut world = start(true).await;
    world.write("Projects/試験/target/out", "build", 0);
    world.write("Projects/試験/project/target/out", "nested", 0);
    world.write("Projects/試験/.env", "keep", 0);
    let copy = measured_copy(&world, TREE).await;
    let target = &copy["cleanup"];
    let request = json!({"_tag":"ClearRebuildable","path":world.path(TREE),"folders":copy["rebuildableFolders"]});
    assert_eq!(request["folders"].as_array().unwrap().len(), 2);
    let open = std::fs::OpenOptions::new()
        .append(true)
        .open(world.path("Projects/試験/target/out"))
        .unwrap();
    refused(&world, target, &request, "process").await;
    drop(open);
    let mut extra = request.clone();
    extra["folders"][0]["path"] = json!("../orchard");
    refused(&world, target, &extra, "ChangedSinceInspection").await;
    world.write("Projects/試験/.gitignore", "target/\n.env\n", 0);
    refused(&world, target, &request, "uncommitted").await;
    world.git(TREE, &["restore", ".gitignore"]);
    world.write("Projects/試験/notes", "keep", 0);
    refused(&world, target, &request, "untracked").await;
    world.git(TREE, &["stash", "-u"]);
    let result = run(&world, target, &request).await;
    assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
    assert!(!world.path("Projects/試験/target").exists());
    assert!(!world.path("Projects/試験/project/target").exists());
    assert!(world.path("Projects/試験/.env").exists());
    world.git(TREE, &["rev-parse", "--verify", "refs/stash"]);
    world.write("Projects/試験/target/new", "new", 0);
    refused(&world, target, &request, "ChangedSinceInspection").await;
    assert!(world.path("Projects/試験/target/new").exists());
    world.stop().await;
}

#[tokio::test]
async fn keeps_changed_outputs_and_repositories_inside_build_folders() {
    let mut world = start(false).await;
    world.write("Projects/orchard/target/out", "build", 10);
    let copy = measured_copy(&world, MAIN).await;
    let request = |copy: &Value| json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    world.write("Projects/orchard/target/out", "rebuilt", 5);
    refused(
        &world,
        &copy["cleanup"],
        &request(&copy),
        "ChangedSinceInspection",
    )
    .await;
    world.git("Projects/orchard/target/nested", &["init", "-b", "main"]);
    let next = measured_copy(&world, MAIN).await;
    refused(
        &world,
        &next["cleanup"],
        &request(&next),
        "nested repository",
    )
    .await;
    assert!(world.path("Projects/orchard/target/nested/.git").exists());
    assert!(world.path("Projects/orchard/target/out").exists());
    world.stop().await;
}

#[tokio::test]
async fn changed_build_output_after_review_is_kept_with_the_worktree() {
    let mut world = start(true).await;
    world.write("Projects/試験/target/report", "first generated report", 0);
    let target = measure(&world, TREE).await;
    let request = remove(&world, inspect(&world, true).await);
    world.write("Projects/試験/target/report", "new report after review", 0);
    let result = run(&world, &target, &request).await;
    let kept = world.path("Projects/試験/target/report").exists();
    world.stop().await;
    assert!(kept, "The post-review report was lost: {result}");
}

#[tokio::test]
async fn keeps_edits_to_linked_output_and_retimestamped_single_files() {
    for linked in [false, true] {
        let mut world = start(false).await;
        world.write("Projects/orchard/target/report", "old report", 5);
        let path = world.path("Projects/orchard/target/report");
        if linked {
            std::fs::hard_link(&path, world.path("Projects/orchard/target/second")).unwrap();
        }
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        let copy = measured_copy(&world, MAIN).await;
        let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
        std::fs::write(&path, "new report").unwrap();
        if !linked {
            std::fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_times(std::fs::FileTimes::new().set_modified(modified))
                .unwrap();
        }
        let result = run(&world, &copy["cleanup"], &request).await;
        let kept = path.exists();
        world.stop().await;
        assert!(kept, "The post-scan report was lost: {result}");
    }
}

#[tokio::test]
async fn build_folder_outside_unrelated_submodule_can_be_cleared() {
    let mut world = start(false).await;
    world.git("local-submodule", &["init", "--bare", "-b", "main"]);
    world.git(MAIN, &["push", &world.text_path("local-submodule"), "main"]);
    world.git(
        MAIN,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            &world.text_path("local-submodule"),
            "vendor",
        ],
    );
    world.git(MAIN, &["commit", "-m", "add unrelated vendor submodule"]);
    world.write("Projects/orchard/target/report", "rebuildable", 0);
    world.write("Projects/orchard/vendor/target/report", "keep", 0);
    let copy = measured_copy(&world, MAIN).await;
    let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    let result = run(&world, &copy["cleanup"], &request).await;
    let vendor_kept = world.path("Projects/orchard/vendor/target/report").exists();
    world.stop().await;
    assert!(vendor_kept);
    assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
}

#[tokio::test]
async fn clears_under_an_ignored_parent_but_leaves_an_inner_worktree_alone() {
    let mut world = start_with(false, |world| {
        world.write(
            "Projects/orchard/.git/info/exclude",
            "tmp/\n.worktrees/\n",
            0,
        );
        world.write("Projects/orchard/tmp/tool/target/out", "build", 0);
        world.write("Projects/orchard/tmp/notes", "keep", 0);
        world.git(
            MAIN,
            &["worktree", "add", "-b", "inner", ".worktrees/inner"],
        );
        world.write("Projects/orchard/.worktrees/inner/target/out", "keep", 0);
    })
    .await;
    let copy = measured_copy(&world, MAIN).await;
    let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    let result = run(&world, &copy["cleanup"], &request).await;
    assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
    assert!(!world.path("Projects/orchard/tmp/tool/target").exists());
    assert!(world.path("Projects/orchard/tmp/notes").exists());
    assert!(
        world
            .path("Projects/orchard/.worktrees/inner/target/out")
            .exists()
    );
    world.stop().await;
}

#[tokio::test]
async fn clearing_one_copy_keeps_other_links_to_the_package_store_eligible() {
    let mut world = start(true).await;
    world.write("store/pkg", "module", 0);
    for folder in [
        "Projects/orchard/target",
        "Projects/試験/target",
        "Projects/試験/libs/target",
    ] {
        std::fs::create_dir_all(world.path(folder)).unwrap();
        std::fs::hard_link(world.path("store/pkg"), world.path(folder).join("pkg")).unwrap();
    }
    let main = measured_copy(&world, MAIN).await;
    let linked = measured_copy(&world, TREE).await;
    for (path, copy) in [(MAIN, main), (TREE, linked)] {
        let request = json!({"_tag":"ClearRebuildable","path":world.path(path),"folders":copy["rebuildableFolders"]});
        let result = run(&world, &copy["cleanup"], &request).await;
        assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
    }
    assert!(world.path("store/pkg").is_file());
    world.stop().await;
}

#[tokio::test]
async fn tracked_build_directory_does_not_hide_edits_to_ignored_output() {
    let mut world = start_with(true, |world| {
        world.write("Projects/試験/build/script.sh", "build", 0);
        world.git(TREE, &["add", "build/script.sh"]);
        world.git(TREE, &["commit", "-m", "build script"]);
        world.write("Projects/試験/build/target/report", "old", 0);
    })
    .await;
    let target = measure(&world, TREE).await;
    let request = remove(&world, inspect(&world, true).await);
    world.write("Projects/試験/build/target/report", "new", 0);
    let result = run(&world, &target, &request).await;
    let kept = world.path("Projects/試験/build/target/report").exists();
    world.stop().await;
    assert!(kept, "{result}");
}

#[tokio::test]
async fn clearing_two_folders_can_remove_both_links_to_the_same_output() {
    let mut world = start(false).await;
    world.write("Projects/orchard/target/report", "report", 0);
    std::fs::create_dir_all(world.path("Projects/orchard/pkg/target")).unwrap();
    std::fs::hard_link(
        world.path("Projects/orchard/target/report"),
        world.path("Projects/orchard/pkg/target/report"),
    )
    .unwrap();
    let copy = measured_copy(&world, MAIN).await;
    let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    let result = run(&world, &copy["cleanup"], &request).await;
    world.stop().await;
    assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
}

async fn edit_during_final_git_check(clear: bool) {
    let mut world = start_with(true, |world| {
        world.write("Projects/試験/target/report", "old", 0);
        world.program(
            "git",
            r#"#!/bin/sh
if [ -f "$HOME/armed" ] && [ "$2" = "$HOME/Projects/試験" ]; then
    case "$*" in
        *"check-ignore "*) touch "$HOME/scanned" ;;
        *"rev-parse --verify HEAD")
            if [ -f "$HOME/scanned" ]; then
                printf edited > "$2/target/report" && touch "$HOME/wrote"
            fi ;;
    esac
fi
PATH="${PATH#*:}" exec git "$@"
"#,
        );
    })
    .await;
    let copy = measured_copy(&world, TREE).await;
    let request = if clear {
        json!({"_tag":"ClearRebuildable","path":world.path(TREE),"folders":copy["rebuildableFolders"]})
    } else {
        remove(&world, inspect(&world, true).await)
    };
    world.write("armed", "", 0);
    let result = run(&world, &copy["cleanup"], &request).await;
    let wrote = world.path("wrote").exists();
    let report = std::fs::read_to_string(world.path("Projects/試験/target/report"));
    world.stop().await;
    assert!(wrote, "{result}");
    assert_eq!(report.as_deref().ok(), Some("edited"), "{result}");
}

#[tokio::test]
async fn clearing_one_folder_keeps_edits_during_the_final_git_check() {
    edit_during_final_git_check(true).await;
}

#[tokio::test]
async fn worktree_removal_keeps_edits_during_the_final_git_check() {
    edit_during_final_git_check(false).await;
}

#[tokio::test]
async fn clearing_hard_linked_symlinks_keeps_the_destination() {
    let mut world = start(false).await;
    world.write("store/tool", "keep", 0);
    let bin = world.path("Projects/orchard/target/.bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(world.path("store/tool"), bin.join("tool")).unwrap();
    std::fs::hard_link(bin.join("tool"), bin.join("alias")).unwrap();
    let copy = measured_copy(&world, MAIN).await;
    let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    let result = run(&world, &copy["cleanup"], &request).await;
    assert_eq!(result["result"]["_tag"], "RebuildableCleared", "{result}");
    assert!(!bin.exists());
    assert_eq!(
        std::fs::read_to_string(world.path("store/tool")).unwrap(),
        "keep"
    );
    world.stop().await;
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_mapping_keeps_build_output_in_use_after_the_file_closes() {
    use std::os::fd::AsRawFd;

    let mut world = start(false).await;
    let name = "Projects/orchard/target/report with spaces";
    world.write(name, "output", 0);
    let copy = measured_copy(&world, MAIN).await;
    let request = json!({"_tag":"ClearRebuildable","path":world.path(MAIN),"folders":copy["rebuildableFolders"]});
    let file = std::fs::File::open(world.path(name)).unwrap();
    let address = unsafe {
        libc::mmap(
            std::ptr::null_mut(),
            1,
            libc::PROT_READ,
            libc::MAP_PRIVATE,
            file.as_raw_fd(),
            0,
        )
    };
    assert_ne!(address, libc::MAP_FAILED);
    drop(file);
    let result = run(&world, &copy["cleanup"], &request).await;
    assert_eq!(unsafe { libc::munmap(address, 1) }, 0);
    assert!(world.path(name).is_file(), "{result}");
    assert!(result.to_string().contains("using this folder"), "{result}");
    let retry = run(&world, &copy["cleanup"], &request).await;
    world.stop().await;
    assert_eq!(retry["result"]["_tag"], "RebuildableCleared", "{retry}");
}

#[tokio::test]
async fn only_unchanged_ignored_files_from_the_review_go_with_the_worktree() {
    let world = start(true).await;
    world.write("Projects/試験/.env", "first", 0);
    world.write("Projects/試験/tiny.log", "x", 0);
    for i in 0..104 {
        world.write(
            &format!("Projects/試験/{i}.log"),
            "longer than the env file",
            0,
        );
    }
    let mut target = measure(&world, TREE).await;
    let review = inspection(&world, true).await;
    assert_eq!(review["ignored"]["total"], 106);
    assert_eq!(review["ignored"]["items"].as_array().unwrap().len(), 100);
    assert!(review["ignoredStamp"].is_string());
    let request = remove(&world, review["fingerprint"].clone());
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    assert!(!review["ignored"]["items"].to_string().contains("tiny.log"));
    world.write("Projects/試験/tiny.log", "y", 0);
    refused(&world, &target, &request, "Ignored files changed").await;
    let review = inspection(&world, true).await;
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    world.write("Projects/試験/new.log", "new", 0);
    refused(
        &world,
        &target,
        &remove(&world, review["fingerprint"].clone()),
        "Ignored files changed",
    )
    .await;
    let review = inspection(&world, true).await;
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    let request = remove(&world, review["fingerprint"].clone());
    let outcome = run(&world, &target, &request).await;
    assert_eq!(outcome["result"]["deletedIgnored"], 107, "{outcome}");
    assert!(!world.path(TREE).exists());
    world.git(MAIN, &["rev-parse", "--verify", "topic"]);
}

#[tokio::test]
async fn reviewed_ignored_files_saved_during_the_final_git_check_survive() {
    let mut world = start_with(true, |world| {
        world.write("Projects/試験/.env", "reviewed", 0);
        world.program("git", r#"#!/bin/sh
if [ -f "$HOME/armed" ] && [ "$2" = "$HOME/Projects/試験" ]; then
    case "$*" in
        *"show-ref --verify --quiet REVERT_HEAD") printf edited > "$2/.env" && touch "$HOME/wrote" ;;
    esac
fi
PATH="${PATH#*:}" exec git "$@"
"#);
    }).await;
    let mut target = measure(&world, TREE).await;
    let review = inspection(&world, true).await;
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    world.write("armed", "", 0);
    let result = run(
        &world,
        &target,
        &remove(&world, review["fingerprint"].clone()),
    )
    .await;
    assert!(world.path("wrote").exists(), "{result}");
    let contents = std::fs::read_to_string(world.path("Projects/試験/.env"));
    world.stop().await;
    assert_eq!(contents.as_deref().ok(), Some("edited"), "{result}");
    assert!(
        result.to_string().contains("Ignored files changed"),
        "{result}"
    );
}

#[tokio::test]
async fn ignored_directories_count_their_files_and_prioritise_env_files() {
    let mut world = start(true).await;
    world.write("Projects/試験/local.log/.env", "secret", 0);
    for i in 0..105 {
        world.write(
            &format!("Projects/試験/local.log/{i}"),
            "longer than the env file",
            0,
        );
    }
    let review = inspection(&world, true).await;
    world.stop().await;
    assert_eq!(review["ignored"]["total"], 106);
    assert_eq!(review["ignored"]["items"][0]["path"], "local.log/.env");
}

#[tokio::test]
async fn a_save_to_the_original_path_during_git_removal_is_not_deleted() {
    let mut world = start_with(true, |world| {
        world.write("Projects/試験/.env", "reviewed", 0);
        world.program(
            "git",
            r#"#!/bin/sh
case "$*" in
    *"worktree remove "*)
        mkdir -p "$HOME/Projects/試験"
        printf new > "$HOME/Projects/試験/.env" ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
        );
    })
    .await;
    let mut target = measure(&world, TREE).await;
    let review = inspection(&world, true).await;
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    let result = run(
        &world,
        &target,
        &remove(&world, review["fingerprint"].clone()),
    )
    .await;
    let contents = std::fs::read_to_string(world.path("Projects/試験/.env"));
    world.stop().await;
    assert_eq!(result["result"]["_tag"], "WorktreeRemoved", "{result}");
    assert_eq!(contents.as_deref().ok(), Some("new"), "{result}");
}

#[tokio::test]
async fn rollback_reports_the_worktree_when_the_original_folder_is_recreated() {
    let mut world = start_with(true, |world| {
        world.write("Projects/試験/.env", "reviewed", 0);
        world.program(
            "git",
            r#"#!/bin/sh
case "$*" in
    *"worktree remove "*) exit 1 ;;
    *"worktree move "*" $HOME/Projects/試験") mkdir -p "$HOME/Projects/試験" ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
        );
    })
    .await;
    let mut target = measure(&world, TREE).await;
    let review = inspection(&world, true).await;
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    let result = run(
        &world,
        &target,
        &remove(&world, review["fingerprint"].clone()),
    )
    .await;
    let entry = std::fs::read_dir(world.path(TREE))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert!(entry.join(".env").is_file());
    world.stop().await;
    assert!(
        result["message"]
            .as_str()
            .unwrap()
            .contains(entry.to_str().unwrap()),
        "{result}"
    );
}

#[tokio::test]
async fn an_empty_ignored_directory_does_not_block_a_reviewed_removal() {
    let mut world = start(true).await;
    std::fs::create_dir(world.path("Projects/試験/empty.log")).unwrap();
    let mut target = measure(&world, TREE).await;
    let review = inspection(&world, true).await;
    assert_eq!(review["ignored"]["total"], 0);
    target["reviewedIgnoredStamp"] = review["ignoredStamp"].clone();
    let result = run(
        &world,
        &target,
        &remove(&world, review["fingerprint"].clone()),
    )
    .await;
    world.stop().await;
    assert_eq!(result["result"]["_tag"], "WorktreeRemoved", "{result}");
}
