#[expect(dead_code, reason = "history tests use the rest")]
mod support;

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

#[tokio::test]
async fn follows_a_repository_that_has_been_quiet_and_checkouts_that_arrive() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let orchard = world.text_path("Projects/orchard");

    world
        .until("the repository has been quiet for a while", |state| {
            state.reports.len() >= 7
        })
        .await;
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
    world.repository("Projects/fruit/mango", None);

    let mango = world.text_path("Projects/fruit/mango");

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
