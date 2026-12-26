#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde_json::{Value, json};
use support::World;

#[tokio::test]
async fn keeps_reporting_its_scans_while_nothing_changes() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("two scans report no changes", |state| {
            state
                .reports
                .iter()
                .filter(|report| {
                    report["_tag"] == "Status"
                        && report["changed"] == json!([])
                        && report["removedPaths"] == json!([])
                })
                .count()
                >= 2
        })
        .await;

    world.stop().await;
}

fn make_named_pipe(path: &Path) {
    let made = Command::new("mkfifo").arg(path).status().unwrap();

    assert!(made.success());
}

#[tokio::test]
async fn a_repository_that_never_answers_leaves_the_others_reported() {
    let mut world = World::new().await;
    let orchard = world.text_path("Projects/orchard");
    world.repository("Projects/orchard", None);
    world.repository("Archive/meadow", None);
    make_named_pipe(&world.path("Archive/meadow/.git/fleetfrog-archive.json"));
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("the healthy repository is reported", |state| {
            latest_status(state, &orchard).is_some_and(|status| status["untracked"]["total"] == 0)
        })
        .await;
    world.write("Projects/orchard/apples.txt", "apples", 0);
    world
        .until("its new file is reported", |state| {
            latest_status(state, &orchard).is_some_and(|status| status["untracked"]["total"] == 1)
        })
        .await;

    assert!(
        world
            .state()
            .reports
            .iter()
            .all(|report| report["_tag"] == "Status" && report["removedPaths"] == json!([]))
    );

    world.stop().await;
}

#[tokio::test]
async fn reports_live_usage_only_while_the_hub_asks_for_it() {
    let live = |state: &support::State| {
        state
            .requests
            .iter()
            .filter(|request| *request == "ReportLiveUsage")
            .count()
    };
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("the agent has scanned", |state| state.reports.len() >= 3)
        .await;
    assert_eq!(live(&world.state()), 0);

    world.state().configuration["schedule"]["liveUsageSeconds"] = json!(1);
    world.configure();
    world
        .until("two live readings arrive", |state| live(state) >= 2)
        .await;

    world.state().configuration["schedule"]
        .as_object_mut()
        .unwrap()
        .remove("liveUsageSeconds");
    world.configure();

    let scans = world.state().reports.len();
    world
        .until("the agent has stopped", |state| {
            state.reports.len() >= scans + 2
        })
        .await;

    let reported = live(&world.state());
    let scans = world.state().reports.len();
    world
        .until("the agent has had time for more", |state| {
            state.reports.len() >= scans + 3
        })
        .await;
    assert_eq!(live(&world.state()), reported);

    world.stop().await;
}

fn latest_checkout<'a>(state: &'a support::State, path: &str) -> Option<&'a Value> {
    state
        .reports
        .iter()
        .rev()
        .filter_map(|report| report.get("changed").or_else(|| report.get("checkouts")))
        .filter_map(Value::as_array)
        .flatten()
        .find(|checkout| checkout["path"] == path)
}

fn latest_status<'a>(state: &'a support::State, path: &str) -> Option<&'a Value> {
    latest_checkout(state, path).map(|checkout| &checkout["status"]["git"])
}

fn latest_main_path<'a>(state: &'a support::State, path: &str) -> Option<&'a str> {
    latest_checkout(state, path)?["worktree"]["mainPath"].as_str()
}

fn names(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

fn log_git(world: &World, costly_folder: &str) {
    let log = world.text_path("git.log");
    let costly = world.text_path("costly");

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
echo "$(basename "$(pwd)") $*" >> "{log}"
case "$(pwd) $*" in *{costly_folder}*status*)
  i=0; while [ -e "{costly}" ] && [ $i -lt 300000 ]; do i=$((i + 1)); done
  [ -e "{costly}" ] && echo "$(basename "$(pwd)") costly" >> "{log}" ;;
esac
PATH="${{PATH#*:}}" exec git "$@"
"#
        ),
    );
}

fn count_git(world: &World, folder: &str, command: &str) -> usize {
    std::fs::read_to_string(world.path("git.log"))
        .unwrap()
        .lines()
        .filter(|line| line.starts_with(&format!("{folder} ")) && line.contains(command))
        .count()
}

#[tokio::test]
async fn keeps_checking_a_repository_in_use_while_quiet_ones_cost_too_much() {
    let mut world = World::new().await;
    log_git(&world, "quiet");
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let untracked = |state: &support::State, file: &str| {
        latest_status(state, &orchard)
            .is_some_and(|git| git["untracked"].to_string().contains(file))
    };

    world
        .until("the first scan arrives", |state| {
            latest_status(state, &orchard).is_some()
        })
        .await;
    world.write("Projects/orchard/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| {
            untracked(state, "first.txt")
        })
        .await;

    world.write("costly", "", 0);
    world
        .until("a costly check of the quiet one ends", |_| {
            count_git(&world, "quiet", "costly") > 0
        })
        .await;

    let costly = count_git(&world, "quiet", " status ");

    for file in ["second.txt", "third.txt"] {
        world.write(&format!("Projects/orchard/{file}"), "1", 0);
        world
            .until("the next file arrives", |state| untracked(state, file))
            .await;
    }

    assert_eq!(count_git(&world, "quiet", " status "), costly);
    world.stop().await;
}

#[tokio::test]
async fn keeps_checking_quiet_repositories_while_one_in_use_costs_too_much() {
    let mut world = World::new().await;
    log_git(&world, "ripe");
    world.repository("Projects/ripe", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let ripe = world.text_path("Projects/ripe");

    world
        .until("the first scan arrives", |state| {
            latest_status(state, &ripe).is_some()
        })
        .await;
    world.write("Projects/ripe/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| {
            latest_status(state, &ripe).is_some_and(|git| git["untracked"]["total"] == 1)
        })
        .await;

    world.write("costly", "", 0);
    world.write("Projects/ripe/second.txt", "1", 0);
    world
        .until("a costly check arrives", |state| {
            latest_status(state, &ripe).is_some_and(|git| git["untracked"]["total"] == 2)
        })
        .await;

    let [costly, quiet] = ["ripe", "quiet"].map(|folder| count_git(&world, folder, " status "));

    world
        .until("the quiet one is checked three more times", |_| {
            count_git(&world, "quiet", " status ") >= quiet + 3
        })
        .await;

    assert_eq!(count_git(&world, "ripe", " status "), costly);
    world.stop().await;
}

#[tokio::test]
async fn finds_a_new_clone_sooner_than_it_checks_git() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(120);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    world.repository("Projects/mango", None);

    let mango = world.text_path("Projects/mango");

    world
        .until("the new clone arrives", |state| {
            latest_status(state, &mango).is_some()
        })
        .await;
    world.stop().await;
}

fn hold_git(world: &World, in_orchard: &str) -> [PathBuf; 3] {
    let [hold, waiting, release] = ["hold", "waiting", "release"].map(|name| world.path(name));

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
case "$(pwd) $*" in
  *orchard*" status "*) {in_orchard} ;;
  *quiet*" status "*)
    if [ -e "{}" ]; then
      touch "{}"
      while [ -e "{}" ] && [ ! -e "{}" ]; do sleep 0.05; done
    fi ;;
esac
PATH="${{PATH#*:}}" exec git "$@"
"#,
            hold.display(),
            waiting.display(),
            hold.display(),
            release.display()
        ),
    );

    [hold, waiting, release]
}

#[tokio::test]
async fn keeps_checking_a_repository_in_use_while_a_quiet_one_is_slow_to_read() {
    let mut world = World::new().await;
    let [hold, waiting, release] = hold_git(&world, r#"touch "scan-$(ls | wc -l).txt""#);

    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");

    world
        .until("the repository in use has changed", |state| {
            state.reports.len() >= 4
        })
        .await;
    std::fs::write(&hold, "").unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while !waiting.exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the quiet repository is read again");

    let scans = std::fs::read_dir(&orchard)
        .unwrap()
        .filter(|entry| {
            let name = entry.as_ref().unwrap().file_name();

            name.to_string_lossy().starts_with("scan-")
        })
        .count() as u64;
    let mango = world.text_path("Projects/mango");

    world.repository("Projects/mango", None);

    world
        .until("two more changes and a new clone arrive", |state| {
            latest_status(state, &orchard)
                .and_then(|git| git["untracked"]["total"].as_u64())
                .is_some_and(|total| total >= scans + 2)
                && latest_status(state, &mango).is_some()
        })
        .await;
    std::fs::write(&release, "").unwrap();
    world.stop().await;
}

#[tokio::test]
async fn follows_a_repository_that_has_been_quiet_and_checkouts_that_arrive() {
    let mut world = World::new().await;
    log_git(&world, "orchard");
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let mango = world.text_path("Projects/fruit/mango");
    let counts = || ["status", "for-each-ref"].map(|command| count_git(&world, "orchard", command));

    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;
    world.repository("Projects/fruit/mango", None);
    world
        .until("the repository has been quiet for a while", |state| {
            state.reports.len() >= 7
        })
        .await;

    let [status, refs] = counts();

    world
        .until("the repository is checked twice more", |state| {
            state.reports.len() >= 9
        })
        .await;

    let [status_later, refs_later] = counts();

    assert!(status_later > status);
    assert_eq!(refs_later, refs);
    assert!(latest_status(&world.state(), &mango).is_none());
    world.git("Projects/orchard", &["branch", "harvest"]);
    world
        .until("the new branch arrives", |state| {
            latest_status(state, &orchard)
                .is_some_and(|git| names(&git["branches"]) == ["harvest", "main"])
        })
        .await;

    let tree = world.text_path("trees/harvest");

    world.git(
        "Projects/orchard",
        &["worktree", "add", "-q", &tree, "harvest"],
    );
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.configure();
    world
        .until("the worktree and the new repository arrive", |state| {
            latest_status(state, &tree).is_some_and(|git| git["head"]["name"] == "harvest")
                && latest_status(state, &mango).is_some()
                && latest_status(state, &orchard)
                    .is_some_and(|git| git["worktrees"][0]["path"] == tree.as_str())
        })
        .await;

    world.stop().await;
}

#[tokio::test]
async fn rereads_stashes_and_a_detached_commit_only_after_they_change() {
    let mut world = World::new().await;
    log_git(&world, "orchard");
    world.repository("Projects/orchard", None);

    for name in ["older", "newer"] {
        world.write("Projects/orchard/notes.txt", name, 0);
        world.git("Projects/orchard", &["stash", "push", "-u", "-m", name]);
    }

    world.git("Projects/orchard", &["switch", "--detach"]);
    world.git(
        "Projects/orchard",
        &["commit", "--allow-empty", "-m", "detached"],
    );
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let unpushed = |state: &support::State| {
        latest_status(state, &orchard).map(|git| git["head"]["unpushedCommits"].clone())
    };
    let counts = || {
        ["status", "stash list", "rev-list", "log -1"]
            .map(|command| count_git(&world, "orchard", command))
    };

    world
        .until("the repository has been quiet for a while", |state| {
            state.reports.len() >= 7
        })
        .await;
    assert_eq!(unpushed(&world.state()), Some(json!(1)));

    let [status, reads @ ..] = counts();

    world
        .until("the repository is checked twice more", |state| {
            state.reports.len() >= 9
        })
        .await;

    let [status_later, reads_later @ ..] = counts();

    assert!(status_later > status);
    assert_eq!(reads_later, reads);

    world.git("Projects/orchard", &["stash", "drop", "stash@{1}"]);
    world
        .until("only the newer stash is left", |state| {
            latest_status(state, &orchard).is_some_and(|git| {
                git["stashes"]["total"] == 1
                    && git["stashes"]["items"][0]["message"] == "On main: newer"
            })
        })
        .await;

    world.git(
        "Projects/orchard",
        &["update-ref", "refs/remotes/origin/main", "HEAD"],
    );
    world
        .until("the detached commit is on a remote", |state| {
            unpushed(state) == Some(json!(0))
        })
        .await;

    world.stop().await;
}

#[tokio::test]
async fn keeps_new_worktrees_with_a_main_checkout_whose_git_directory_moved() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);

    let orchard = world.text_path("Projects/orchard");
    let [spring, autumn] =
        ["spring", "autumn"].map(|name| world.text_path(&format!("trees/{name}")));

    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();
    world
        .until("the first scan arrives", |state| {
            latest_status(state, &orchard).is_some()
        })
        .await;
    world.git(
        "Projects/orchard",
        &[
            "init",
            "-q",
            "--separate-git-dir",
            &world.text_path("orchard.git"),
        ],
    );
    world.git("Projects/orchard", &["worktree", "add", "-q", &spring]);
    world
        .until("the first worktree arrives", |state| {
            latest_main_path(state, &spring).is_some()
        })
        .await;
    world.git("Projects/orchard", &["worktree", "add", "-q", &autumn]);
    world
        .until("the new worktree arrives", |state| {
            latest_main_path(state, &autumn).is_some()
        })
        .await;

    for tree in [&spring, &autumn] {
        assert_eq!(latest_main_path(&world.state(), tree), Some(&*orchard));
    }

    world.stop().await;
}

#[tokio::test]
async fn follows_a_worktree_whose_main_checkout_left_the_scanned_folders() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);

    let tree = world.text_path("Projects/harvest");
    let moved = world.text_path("elsewhere/orchard");

    world.git("Projects/orchard", &["worktree", "add", "-q", &tree]);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();
    world
        .until("the first scan arrives", |state| {
            latest_main_path(state, &tree).is_some()
        })
        .await;
    std::fs::create_dir_all(world.path("elsewhere")).unwrap();
    std::fs::rename(world.path("Projects/orchard"), &moved).unwrap();
    world.git("elsewhere/orchard", &["worktree", "repair", &tree]);
    world
        .until("the worktree is read from the new place", |state| {
            latest_main_path(state, &tree) == Some(&*moved)
                && latest_status(state, &tree).is_some_and(|git| git["head"]["name"] == "harvest")
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn corrects_a_report_that_was_abandoned_before_the_hub_confirmed_it() {
    let mut world = World::new().await;
    let [hold, waiting, release] = hold_git(&world, ":");
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let untracked = |state: &support::State, total: u64| {
        latest_status(state, &orchard).is_some_and(|git| git["untracked"]["total"] == total)
    };

    world
        .until("the first scan arrives", |state| untracked(state, 0))
        .await;
    world.write("Projects/orchard/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| untracked(state, 1))
        .await;

    std::fs::write(&hold, "").unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while !waiting.exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the quiet repository is read again");
    world.state().unanswered_report = Some("second.txt".into());
    world.write("Projects/orchard/second.txt", "1", 0);
    world
        .until("the second file arrives", |state| untracked(state, 2))
        .await;

    std::fs::remove_file(world.path("Projects/orchard/second.txt")).unwrap();
    std::fs::write(&release, "").unwrap();
    world
        .until("the hub hears that the second file went", |state| {
            untracked(state, 1)
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn says_when_a_repository_is_damaged() {
    let mut world = World::new().await;
    let damage: [(&str, &[&str]); 4] = [
        ("emptied-head", &["HEAD"]),
        ("emptied-branch", &["refs/heads/main"]),
        ("no-objects", &[]),
        ("no-origin", &["HEAD"]),
    ];

    for (name, emptied) in damage {
        let folder = format!("Projects/{name}");
        let origin = format!("https://example.test/{name}.git");

        world.repository(&folder, (name != "no-origin").then_some(origin.as_str()));

        if name != "no-origin" {
            let linked = format!("../{name}-linked");

            world.git(&folder, &["worktree", "add", "-q", &linked]);
        }

        for file in emptied {
            world.write(&format!("{folder}/.git/{file}"), "", 0);
        }
    }

    std::fs::remove_dir_all(world.path("Projects/no-objects/.git/objects")).unwrap();
    std::fs::create_dir_all(world.path("Projects/not-a-repository/.git")).unwrap();
    world.start();
    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;

    let failure = |name: &str| {
        let path = world.text_path(&format!("Projects/{name}"));

        latest_checkout(&world.state(), &path)
            .and_then(|checkout| checkout["status"]["message"].as_str().map(String::from))
    };

    for (name, part) in [
        ("emptied-head", "emptied-head/.git/HEAD"),
        ("emptied-head-linked", "emptied-head/.git/HEAD"),
        ("no-objects", "no-objects/.git/objects"),
        ("no-objects-linked", "no-objects/.git/objects"),
    ] {
        let part = world.text_path(&format!("Projects/{part}"));

        assert_eq!(
            failure(name),
            Some(format!(
                "The repository is damaged. {part} is missing or can't be read."
            ))
        );
    }

    assert_eq!(
        failure("emptied-branch").as_deref(),
        Some("The repository is damaged. Its current branch can't be read.")
    );
    assert_eq!(
        world.state().reports[0]["checkouts"]
            .as_array()
            .unwrap()
            .len(),
        6
    );

    world.stop().await;
}

#[tokio::test]
async fn reports_a_previously_read_archive_that_stops_answering_after_restart() {
    let mut world = World::new().await;
    let archived = world.text_path("Archive/meadow");
    world.repository("Projects/orchard", None);
    world.repository("Archive/meadow", None);
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.start();
    world
        .until("both repositories are read", |state| {
            latest_status(state, &archived).is_some()
        })
        .await;
    world.stop().await;
    world.state().reports.clear();
    make_named_pipe(&world.path("Archive/meadow/.git/fleetfrog-archive.json"));
    world.start();
    world
        .until("the healthy copy is reported", |state| {
            latest_status(state, &world.text_path("Projects/orchard")).is_some()
        })
        .await;
    world.stop().await;
    let state = world.state();
    let report = state
        .reports
        .iter()
        .find(|report| report["_tag"] == "Status")
        .unwrap();
    assert_eq!(report["removedPaths"], json!([]));
    assert_eq!(report["unavailablePaths"], json!([archived]));
}

#[tokio::test]
async fn moving_a_checkout_off_a_connected_drive_removes_the_old_path() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    let path = world.text_path("Projects/orchard");
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("the first reading", |state| {
            latest_status(state, &path).is_some()
        })
        .await;
    std::fs::rename(&path, world.path("elsewhere")).unwrap();
    world
        .until("the old checkout is removed", |state| {
            state.reports.iter().any(|report| {
                report["removedPaths"] == json!([path]) && report.get("unavailablePaths").is_none()
            })
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn losing_access_to_a_symlinked_folder_does_not_remove_its_checkouts() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let mut world = World::new().await;
    world.repository("Projects/healthy", None);
    world.repository("Private/code/orchard", None);
    let path = world.text_path("Private/code/orchard");
    let parent = world.path("Private");
    symlink(world.path("Private/code"), world.path("Code")).unwrap();
    world.state().configuration["discoveryRoots"] =
        json!([world.path("Projects"), world.path("Code")]);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("a first reading", |s| latest_status(s, &path).is_some())
        .await;
    world.state().reports.clear();
    std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o000)).unwrap();
    world
        .until("the agent checks the folder", |s| {
            s.reports.iter().any(|r| {
                r["unavailablePaths"] == json!([path]) || r["removedPaths"] == json!([path])
            })
        })
        .await;
    world.stop().await;
    let first = world.state().reports.clone();
    world.state().reports.clear();
    world.start();
    world
        .until("the healthy checkout returns", |s| {
            latest_status(s, &world.text_path("Projects/healthy")).is_some()
        })
        .await;
    world.stop().await;
    std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o700)).unwrap();
    for reports in [first, world.state().reports.clone()] {
        let report = reports
            .iter()
            .find(|r| r["unavailablePaths"] == json!([path]) || r["removedPaths"] == json!([path]))
            .expect("agent reports the inaccessible checkout");
        assert_eq!(report["removedPaths"], json!([]));
        assert_eq!(report["unavailablePaths"], json!([path]));
    }
}

#[tokio::test]
async fn incomplete_git_reads_keep_the_last_work_without_hiding_healthy_worktrees() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    for directory in ["Projects/shop", "Projects/orchard", "Projects/field"] {
        world.repository(directory, None);
    }
    world.repository("Projects/head", Some("https://example.test/demo/head.git"));
    world.repository("Projects/current", None);
    let current = world.text_path("Projects/current");
    world.repository("Projects/branch", None);
    world.git("Projects/branch", &["switch", "-c", "feature"]);
    world.git(
        "Projects/branch",
        &["commit", "--allow-empty", "-m", "unsent"],
    );
    world.git("Projects/branch", &["switch", "main"]);
    let head = world.text_path("Projects/head");
    let branch = world.text_path("Projects/branch");
    let linked = world.text_path("Private/harvest");
    world.git("Projects/field", &["worktree", "add", "-q", &linked]);
    world.write("Projects/shop/notes/draft", "fruit", 0);
    world.write("Projects/orchard/notes", "trees", 0);
    world.git("Projects/orchard", &["add", "notes"]);
    let shop = world.text_path("Projects/shop");
    let orchard = world.text_path("Projects/orchard");
    let field = world.text_path("Projects/field");
    world.start();
    world
        .until("all readings", |s| {
            [&shop, &orchard, &field, &linked, &branch, &head, &current]
                .iter()
                .all(|path| latest_status(s, path).is_some())
        })
        .await;
    world.stop().await;
    world.state().reports.clear();
    let blocked = [
        "Projects/current/.git/refs/heads/main",
        "Projects/head/.git/HEAD",
        "Projects/branch/.git/refs/heads/feature",
        "Projects/shop/notes",
        "Projects/orchard/.git/index",
        "Private",
    ]
    .map(|name| world.path(name));
    for path in &blocked {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
    }
    world.start();
    world
        .until("the scan finishes", |s| {
            s.reports
                .iter()
                .any(|r| r["_tag"] == "Status" || r["_tag"] == "Discovery")
        })
        .await;
    world.stop().await;
    for path in &blocked {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let state = world.state();
    let report = state
        .reports
        .iter()
        .find(|r| r["_tag"] == "Status" || r["_tag"] == "Discovery")
        .unwrap();
    assert_eq!(
        report["unavailablePaths"],
        json!([linked, branch, current, head, orchard, shop])
    );
    assert_eq!(report["removedPaths"], json!([]));
    assert!(latest_status(&state, &field).is_some_and(Value::is_object));
}
