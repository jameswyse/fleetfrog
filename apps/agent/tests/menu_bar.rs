#![cfg(target_os = "macos")]

#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use serde_json::{Value, json};
use support::World;

fn saved(world: &World) -> Value {
    serde_json::from_slice(&std::fs::read(world.path("config/menu-bar.json")).unwrap()).unwrap()
}

#[tokio::test]
async fn the_hub_shows_the_menu_bar_and_gives_it_the_dashboards_address() {
    let mut world = World::new().await;

    world.start();
    world.send(json!({"_tag": "SetMenuBar", "visible": true}));
    world
        .until("the agent says its menu bar shows", |state| {
            state
                .advertised
                .iter()
                .any(|capabilities| capabilities["menuBarVisible"] == true)
        })
        .await;

    while saved(&world)["dashboard"].is_null() {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    let saved = saved(&world);

    assert_eq!(saved["visible"], true);
    assert_eq!(saved["icon"], "colour");
    assert_eq!(saved["dashboard"]["address"], "http://127.0.0.1:7420");
}

#[tokio::test]
async fn the_menu_reads_its_limits_again_once_the_hub_stops_collecting_sessions() {
    let mut world = World::new().await;
    let reads = |state: &support::State| {
        state
            .requests
            .iter()
            .filter(|request| *request == "ReadMenuBar")
            .count()
    };

    world.write("config/menu-bar.json", r#"{"visible":true}"#, 0);
    world.collect(&["codex"]);
    world.start();
    world
        .until("the menu bar has read from the hub twice", |state| {
            reads(state) == 2
        })
        .await;
    world.collect(&[]);
    world
        .until("the menu bar has read again", |state| reads(state) == 3)
        .await;
}

#[tokio::test]
async fn hiding_the_menu_bar_from_a_terminal_reaches_the_hub() {
    let mut world = World::new().await;

    assert!(
        world
            .command(&["agent", "menu-bar", "show"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world.start();
    world
        .until("the menu bar has read from the hub", |state| {
            state
                .requests
                .iter()
                .any(|request| request == "ReadMenuBar")
        })
        .await;
    assert!(
        world
            .command(&["agent", "menu-bar", "hide"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world
        .until("the agent says its menu bar is hidden", |state| {
            state
                .advertised
                .iter()
                .any(|capabilities| capabilities["menuBarVisible"] == false)
        })
        .await;
}
