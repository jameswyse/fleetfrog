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
        .until("three scans follow the first", |state| {
            state.requests.iter().filter(|tag| *tag == "Report").count() >= 4
        })
        .await;

    world.stop().await;
}
