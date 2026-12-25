#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::time::Duration;

use support::World;

#[tokio::test]
async fn a_thread_waiting_its_turn_is_left_alone_once_sessions_are_denied() {
    let mut world = World::new().await;
    world.program(
        "t3",
        r#"#!/bin/sh
[ "$1" = --version ] && exec echo "t3 v0.1.17"
sleep 0.1
echo "$3" >> "$HOME/shown"
echo "{\"thread\":{\"threadId\":\"$3\",\"title\":\"Water the seedlings\"}}"
"#,
    );
    {
        let mut state = world.state();
        state.configuration["readsT3Threads"] = true.into();
        state.t3_threads.extend(["one", "two"]);
    }
    world.start();
    world
        .until("the first thread is reported", |state| {
            state
                .t3_reports
                .iter()
                .any(|report| report["answer"]["thread"] == "one")
        })
        .await;

    let denied = world.command(&["deny", "sessions"]).status().await.unwrap();
    assert!(denied.success());
    tokio::time::sleep(Duration::from_secs(8)).await;
    assert_eq!(fs::read_to_string(world.path("shown")).unwrap(), "one\n");
}
