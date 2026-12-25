#[expect(dead_code, reason = "history tests use the rest")]
mod support;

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

fn latest_status<'a>(state: &'a support::State, path: &str) -> Option<&'a Value> {
    let lists = state
        .reports
        .iter()
        .rev()
        .filter_map(|report| report.get("changed").or_else(|| report.get("checkouts")));

    lists
        .filter_map(Value::as_array)
        .flatten()
        .find(|checkout| checkout["path"] == path)
        .map(|checkout| &checkout["status"]["git"])
}

fn names(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

fn log_git_and_make_quiet_repositories_costly(world: &World) {
    let log = world.text_path("git.log");

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
echo "$(basename "$(pwd)") $*" >> "{log}"
case "$(pwd) $*" in *quiet*status*) i=0; while [ $i -lt 300000 ]; do i=$((i + 1)); done ;; esac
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
    log_git_and_make_quiet_repositories_costly(&world);
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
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
async fn reports_a_repository_in_use_before_it_reads_the_quiet_ones() {
    let mut world = World::new().await;
    let [hold, waiting, release] = ["hold", "waiting", "release"].map(|name| world.path(name));

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
case "$(pwd) $*" in
  *orchard*" status "*) touch "scan-$(ls | wc -l).txt" ;;
  *quiet*" status "*)
    if [ -e "{}" ]; then
      touch "{}"
      while [ ! -e "{}" ]; do sleep 0.05; done
    fi ;;
esac
PATH="${{PATH#*:}}" exec git "$@"
"#,
            hold.display(),
            waiting.display(),
            release.display()
        ),
    );
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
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
        .count();

    world
        .until("its latest change arrives", |state| {
            latest_status(state, &orchard).is_some_and(|git| git["untracked"]["total"] == scans)
        })
        .await;
    std::fs::write(&release, "").unwrap();
    world.stop().await;
}

#[tokio::test]
async fn follows_a_repository_that_has_been_quiet_and_checkouts_that_arrive() {
    let mut world = World::new().await;
    log_git_and_make_quiet_repositories_costly(&world);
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
