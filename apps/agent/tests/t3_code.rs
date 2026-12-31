#[path = "support/pipe.rs"]
mod pipe;
#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::time::Duration;

use pipe::Pipe;
use serde_json::{Value, json};
use support::{World, key};

fn read(thread: &str, sessions: &[&str]) -> Value {
    let sessions: Vec<_> = sessions
        .iter()
        .map(|session| json!({"tool":"codex","session":session}))
        .collect();

    json!({"_tag":"Read","thread":thread,"sessions":sessions})
}

fn codex(world: &World, session: &str, folder: &str) {
    let rows = [
        json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta",
            "payload":{"id":session,"cwd":folder}}),
        json!({"timestamp":"2026-12-20T00:00:01Z","type":"response_item","payload":{
            "type":"message","role":"user","content":[{"type":"input_text","text":"Prune"}]}}),
    ];

    world.write(
        &format!(".codex/sessions/2026/12/rollout-2026-12-20T00-00-00-{session}.jsonl"),
        rows.map(|row| format!("{row}\n")).concat(),
        20,
    );
}

fn claude(session: &str, folder: &str) -> String {
    let row = json!({"type":"user","sessionId":session,"cwd":folder,
        "timestamp":"2026-12-20T10:02:00.000Z","message":{"role":"user","content":"Prune"}});

    format!("{row}\n")
}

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
        state
            .t3_threads
            .extend(["one", "two"].map(|thread| read(thread, &[])));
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

    let denied = world
        .command(&["agent", "deny", "sessions"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    tokio::time::sleep(Duration::from_secs(8)).await;
    assert_eq!(fs::read_to_string(world.path("shown")).unwrap(), "one\n");
}

#[tokio::test]
async fn a_thread_is_named_only_when_none_of_its_sessions_is_private() {
    const PUBLIC: &str = "11111111-1111-4111-8111-111111111111";
    const PRIVATE: &str = "22222222-2222-4222-8222-222222222222";
    const UNKNOWN: &str = "33333333-3333-4333-8333-333333333333";
    const DISABLED: &str = "55555555-5555-4555-8555-555555555555";

    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    codex(&world, PUBLIC, &elsewhere);
    codex(&world, PRIVATE, &private);
    world.write(
        &format!(".claude/projects/fruit/{DISABLED}.jsonl"),
        claude(DISABLED, &elsewhere),
        20,
    );
    world.write(
        "subagent.jsonl",
        format!(
            "{}\n",
            json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta",
                "payload":{"id":"44444444-4444-4444-8444-444444444444","cwd":private,"parent_thread_id":PUBLIC}})
        ),
        20,
    );

    let folder = world.path(".local/share/opencode");

    fs::create_dir_all(&folder).unwrap();

    let database = rusqlite::Connection::open(folder.join("opencode.db")).unwrap();

    database
        .execute_batch(
            &include_str!("fixtures/activity/opencode.sql")
                .replace("/home/orchard/orchard-app", &elsewhere),
        )
        .unwrap();
    world.collect(&["codex", "claude-code", "opencode"]);
    world.program(
        "t3",
        r#"#!/bin/sh
[ "$1" = --version ] && exec echo "t3 v0.1.17"
[ "$3" = deleted ] && echo "Thread $3 is no longer available" >&2 && exit 1
[ "$3" = joined ] && mv "$HOME/subagent.jsonl" "$HOME/.codex/sessions/rollout-2026-12-20T00-00-00-44444444-4444-4444-8444-444444444444.jsonl"
echo "{\"thread\":{\"threadId\":\"$3\",\"title\":\"About $3\"}}"
"#,
    );
    let denied = world
        .command(&["agent", "deny", "sessions", &private])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world.start();
    world
        .until("every shared session is collected", |state| {
            ["codex", "claude-code", "opencode"]
                .iter()
                .all(|tool| state.stored.keys().any(|key| key.starts_with(tool)))
        })
        .await;
    world.stop().await;
    world.write(
        &format!(".claude/projects/fruit/{DISABLED}/subagents/agent-a1.jsonl"),
        claude(DISABLED, &private),
        20,
    );
    database
        .execute_batch("alter table session_v2 rename to session_v3")
        .unwrap();

    let unreadable = world
        .state()
        .stored
        .keys()
        .find_map(|key| {
            Some(
                key.strip_prefix("opencode/")?
                    .trim_end_matches('/')
                    .to_owned(),
            )
        })
        .unwrap();

    world.collect(&["codex", "opencode"]);
    {
        let mut state = world.state();
        state.configuration["readsT3Threads"] = true.into();
        state.t3_threads.extend([
            read("private", &[PRIVATE]),
            read("both", &[PUBLIC, PRIVATE]),
            read("unknown", &[PUBLIC, UNKNOWN]),
            read("unnamed", &[]),
            json!({"_tag":"Read","thread":"unreadable","sessions":[{"tool":"opencode","session":unreadable}]}),
            json!({"_tag":"Read","thread":"disabled","sessions":[
                {"tool":"codex","session":PUBLIC},{"tool":"claude-code","session":DISABLED}]}),
            read("deleted", &[PRIVATE]),
            read("shared", &[PUBLIC]),
            read("joined", &[PUBLIC]),
        ]);
    }
    world.start();
    world
        .until("the last thread is reported", |state| {
            state
                .t3_reports
                .iter()
                .any(|report| report["answer"]["thread"] == "joined")
        })
        .await;

    let state = world.state();
    let titles: Vec<_> = state
        .t3_reports
        .iter()
        .filter_map(|report| report["answer"]["title"].as_str())
        .collect();
    assert_eq!(titles, ["About shared"]);
    assert!(state.t3_reports.iter().any(|report| {
        report["answer"]["_tag"] == "Missing" && report["answer"]["thread"] == "deleted"
    }));
}

#[tokio::test]
async fn a_thread_stays_unnamed_when_one_of_its_tools_is_turned_off_during_the_check() {
    const CODEX: &str = "11111111-1111-4111-8111-111111111111";
    const CLAUDE: &str = "22222222-2222-4222-8222-222222222222";
    const SLOW_TO_PLACE: &str = "33333333-3333-4333-8333-333333333333";

    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let pipe = Pipe::new(world.path("clients/acme/slow/.git"));

    fs::create_dir_all(&elsewhere).unwrap();
    codex(&world, CODEX, &elsewhere);
    world.write(
        &format!(".claude/projects/fruit/{CLAUDE}.jsonl"),
        claude(CLAUDE, &elsewhere),
        20,
    );
    world.program(
        "t3",
        r#"#!/bin/sh
[ "$1" = --version ] && exec echo "t3 v0.1.17"
until [ -e "$HOME/read-now" ]; do sleep 0.05; done
echo "{\"thread\":{\"threadId\":\"$3\",\"title\":\"About $3\"}}"
"#,
    );
    let denied = world
        .command(&["agent", "deny", "sessions", &private])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    {
        let mut state = world.state();
        state.configuration["readsT3Threads"] = true.into();
        state
            .t3_threads
            .push_back(json!({"_tag":"Read","thread":"both","sessions":[
            {"tool":"codex","session":CODEX},{"tool":"claude-code","session":CLAUDE}]}));
    }
    world.start();
    world
        .until_collected(&[key("codex", CODEX, None), key("claude-code", CLAUDE, None)])
        .await;
    codex(&world, SLOW_TO_PLACE, &format!("{private}/slow"));
    world.write("read-now", "", 0);

    let check_under_way = pipe.until_read().await;

    world.state().configuration["collectSessions"] = json!(["codex"]);
    world.configure();
    tokio::time::sleep(Duration::from_secs(1)).await;
    drop(check_under_way);
    world
        .until("the thread is reported", |state| {
            state
                .t3_reports
                .iter()
                .any(|report| report["answer"]["thread"] == "both")
        })
        .await;

    assert!(
        world
            .state()
            .t3_reports
            .iter()
            .all(|report| report["answer"]["title"].is_null())
    );
}

#[tokio::test]
async fn the_version_is_reported_only_while_the_machine_shares_sessions() {
    let mut world = World::new().await;
    world.program("t3", "#!/bin/sh\necho 't3 v0.1.17'\n");
    world.state().configuration["readsT3Threads"] = true.into();
    let denied = world
        .command(&["agent", "deny", "sessions"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world.start();
    world
        .until("the machine's usage is reported", |state| {
            !state.usage_reports.is_empty()
        })
        .await;
    assert!(world.state().t3_reports.is_empty());

    let allowed = world
        .command(&["agent", "allow", "sessions"])
        .status()
        .await
        .unwrap();
    assert!(allowed.success());
    world
        .until("the version is reported", |state| {
            state
                .t3_reports
                .iter()
                .any(|report| report["version"] == "0.1.17")
        })
        .await;
    world.stop().await;
}
