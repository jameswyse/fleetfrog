#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

use serde_json::{Value, json};
use support::{State, World, key};

const KEPT: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const GONE: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const TWO_PASSES: Duration = Duration::from_secs(12);

fn log(session: &str) -> String {
    format!(".claude/projects/fruit/{session}.jsonl")
}

fn recording(session: &str) -> Value {
    json!({"session": session, "subagent": null})
}

fn reported(state: &State) -> Vec<Value> {
    state
        .missing
        .iter()
        .flat_map(|report| report["missing"].as_array().unwrap().clone())
        .collect()
}

async fn world_awaiting(sessions: &[&str], wait_seconds: u64) -> World {
    let world = World::new().await;

    world.collect(&["claude-code"]);
    {
        let mut state = world.state();
        state.configuration["missingSessionSeconds"] = json!(wait_seconds);
        state.configuration["schedule"]["dashboardVisible"] = json!(true);
        state.awaited = sessions.iter().map(|session| recording(session)).collect();
    }
    world
}

fn write_log(world: &World, session: &str) {
    world.write(
        &log(session),
        include_str!("fixtures/claude-code.jsonl"),
        20,
    );
}

async fn after_two_more_passes(world: &World) {
    world
        .until_collected(&[key("claude-code", KEPT, None)])
        .await;
    tokio::time::sleep(TWO_PASSES).await;
}

#[tokio::test]
async fn a_session_whose_file_stays_gone_is_reported_after_the_wait() {
    let mut world = world_awaiting(&[GONE, KEPT], 2).await;

    write_log(&world, KEPT);
    world.start();
    world
        .until("the missing session is reported", |state| {
            !reported(state).is_empty()
        })
        .await;

    let state = world.state();

    assert_eq!(
        state.missing[0],
        json!({"tool": "claude-code", "missing": []})
    );
    assert!(
        reported(&state)
            .iter()
            .all(|session| *session == recording(GONE))
    );
}

#[tokio::test]
async fn a_file_that_comes_back_is_not_reported() {
    let mut world = world_awaiting(&[GONE], 12).await;

    write_log(&world, KEPT);
    world.start();
    world
        .until("the hub says what it waits for", |state| {
            !state.missing.is_empty()
        })
        .await;
    write_log(&world, GONE);
    tokio::time::sleep(Duration::from_secs(12) + TWO_PASSES).await;

    let state = world.state();

    assert!(state.missing.len() > 1);
    assert_eq!(reported(&state), Vec::<Value>::new());
}

#[tokio::test]
async fn nothing_is_reported_while_a_session_folder_cannot_be_read() {
    let mut world = world_awaiting(&[GONE], 2).await;
    let locked = world.path(".claude/projects/locked");

    write_log(&world, KEPT);
    fs::create_dir_all(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    world.start_logging(&world.path("agent.log"));
    after_two_more_passes(&world).await;
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();

    assert_eq!(world.state().missing, Vec::<Value>::new());
    assert_eq!(
        fs::read_to_string(world.path("agent.log"))
            .unwrap()
            .matches("Can't tell which Claude sessions were deleted")
            .count(),
        1
    );
}

#[tokio::test]
async fn nothing_is_reported_while_the_sessions_folder_is_away() {
    let mut world = world_awaiting(&[GONE], 2).await;

    fs::create_dir_all(world.path(".claude")).unwrap();
    world.start_logging(&world.path("agent.log"));
    world
        .until("the agent has connected", |state| {
            state.requests.iter().any(|request| request == "Report")
        })
        .await;
    tokio::time::sleep(TWO_PASSES).await;

    assert_eq!(world.state().missing, Vec::<Value>::new());
    assert!(
        !fs::read_to_string(world.path("agent.log"))
            .unwrap()
            .contains("Can't tell")
    );
}

#[tokio::test]
async fn a_hub_that_does_not_ask_is_told_nothing() {
    let mut world = world_awaiting(&[GONE], 2).await;

    write_log(&world, KEPT);
    world
        .state()
        .configuration
        .as_object_mut()
        .unwrap()
        .remove("missingSessionSeconds");
    world.start();
    after_two_more_passes(&world).await;

    assert_eq!(world.state().missing, Vec::<Value>::new());
}
