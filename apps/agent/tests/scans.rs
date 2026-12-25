#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use serde_json::json;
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
