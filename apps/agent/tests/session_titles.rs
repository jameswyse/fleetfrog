#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::io::Write;

use serde_json::{Value, json};
use support::{State, World, key};

const FIXTURE_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const PI_FILE: &str = ".pi/agent/sessions/--orchard--/2026-12-24T16-08-51-546Z_0f8fad5b-d9cb-469f-a165-70867728950e.jsonl";
const PI_KEY: &str = "2172f995-4a78-8c41-952b-345d86225499";

fn claude_file() -> String {
    format!(".claude/projects/fruit/{FIXTURE_ID}.jsonl")
}

fn lines(rows: &[Value]) -> String {
    rows.iter().map(|row| format!("{row}\n")).collect()
}

fn append(world: &World, path: &str, rows: &[Value]) {
    fs::OpenOptions::new()
        .append(true)
        .open(world.path(path))
        .unwrap()
        .write_all(lines(rows).as_bytes())
        .unwrap();
}

fn claude_title(title: &str) -> Value {
    json!({"type":"custom-title","customTitle":title,"sessionId":FIXTURE_ID})
}

fn generated_title(title: &str) -> Value {
    json!({"type":"ai-title","aiTitle":title,"sessionId":FIXTURE_ID})
}

fn dsh_title(title: &str, source: &str) -> Value {
    json!({"type":"session/title","time":1780480800900_u64,"seq":90,
        "data":{"title":title,"messageSeqs":[],"source":{"kind":source}}})
}

fn pi_name(name: &str) -> Value {
    json!({"type":"session_info","id":"0000000f","parentId":null,
        "timestamp":"2026-12-24T16:30:00.000Z","name":name})
}

fn codex_name(name: &str, updated_at: &str) -> Value {
    json!({"id":FIXTURE_ID,"thread_name":name,"updated_at":updated_at})
}

fn titled(tool: &str, session: &str, title: Option<&str>) -> Value {
    json!({"tool":tool,"titles":[{"session":session,"title":title}]})
}

async fn until_titled(world: &World, tool: &str, session: &str, title: Option<&str>) {
    let expected = titled(tool, session, title);

    world
        .until(&expected.to_string(), |state: &State| {
            state.titles.last() == Some(&expected)
        })
        .await;
}

async fn world_that_saves_titles(tool: &str) -> World {
    let world = World::new().await;

    world.collect(&[tool]);
    {
        let mut state = world.state();
        state.configuration["savesSessionTitles"] = json!(true);
        state.configuration["schedule"]["dashboardVisible"] = json!(true);
    }
    world
}

#[tokio::test]
async fn a_new_title_is_sent_without_the_transcript() {
    let mut world = world_that_saves_titles("claude-code").await;
    let log = include_str!("fixtures/claude-code.jsonl").to_owned();

    world.write(
        &claude_file(),
        log + &lines(&[generated_title("Count some fruit")]),
        1,
    );
    world.start();
    until_titled(&world, "claude-code", FIXTURE_ID, Some("Count some fruit")).await;
    world
        .until_collected(&[key("claude-code", FIXTURE_ID, None)])
        .await;

    let sent = world.state().batches.len();

    append(&world, &claude_file(), &[claude_title("Mango stocktake")]);
    until_titled(&world, "claude-code", FIXTURE_ID, Some("Mango stocktake")).await;

    append(
        &world,
        &claude_file(),
        &[
            generated_title("Count some fruit"),
            claude_title("Mango stocktake"),
            claude_title("Kiwi stocktake"),
            generated_title("Count some fruit"),
        ],
    );
    until_titled(&world, "claude-code", FIXTURE_ID, Some("Kiwi stocktake")).await;
    assert_eq!(world.state().titles.len(), 3);
    assert_eq!(world.state().batches.len(), sent);
}

#[tokio::test]
async fn codex_names_come_from_its_index() {
    let mut world = world_that_saves_titles("codex").await;
    let index = ".codex/session_index.jsonl";

    world.write(
        &format!(".codex/sessions/rollout-2026-12-20T00-00-00-{FIXTURE_ID}.jsonl"),
        include_str!("fixtures/codex.jsonl"),
        60,
    );
    world.write(
        index,
        lines(&[
            codex_name("Count fruit", "2026-12-24T16:30:00Z"),
            codex_name("Mango stocktake", "2026-12-24T16:29:58.5Z"),
        ]),
        60,
    );
    world.start();
    until_titled(&world, "codex", FIXTURE_ID, Some("Mango stocktake")).await;

    append(
        &world,
        index,
        &[codex_name("Kiwi stocktake", "2026-12-24T16:30:00Z")],
    );
    until_titled(&world, "codex", FIXTURE_ID, Some("Kiwi stocktake")).await;
    assert_eq!(world.state().titles.len(), 2);
}

#[tokio::test]
async fn codex_names_in_two_folders_give_the_newest() {
    let mut world = world_that_saves_titles("codex").await;

    world.write(
        &format!(".codex/sessions/rollout-2026-12-20T00-00-00-{FIXTURE_ID}.jsonl"),
        include_str!("fixtures/codex.jsonl"),
        60,
    );
    world.write(
        ".codex/session_index.jsonl",
        lines(&[codex_name("Mango stocktake", "2026-12-24T16:30:00Z")]),
        60,
    );
    world.write(
        ".codex-backup/session_index.jsonl",
        lines(&[codex_name("Count fruit", "2026-12-01T08:00:00Z")]),
        60,
    );
    world.start();
    until_titled(&world, "codex", FIXTURE_ID, Some("Mango stocktake")).await;
}

#[tokio::test]
async fn deepseek_titles_leave_out_its_own_cut_of_the_first_prompt() {
    let mut world = world_that_saves_titles("deepseek").await;
    let path = format!(".dsh/sessions/orchard/{FIXTURE_ID}/session.v4.jsonl");
    let log = include_str!("fixtures/deepseek.jsonl").to_owned();

    world.write(
        &path,
        log + &lines(&[dsh_title("Count the mang", "fallback")]),
        1,
    );
    world.start();
    world
        .until_collected(&[key("deepseek", FIXTURE_ID, None)])
        .await;
    append(&world, &path, &[dsh_title("Mango stocktake", "provider")]);
    until_titled(&world, "deepseek", FIXTURE_ID, Some("Mango stocktake")).await;
    assert_eq!(world.state().titles.len(), 1);
}

#[tokio::test]
async fn an_empty_pi_name_removes_the_title() {
    let mut world = world_that_saves_titles("pi").await;
    let log = include_str!("fixtures/activity/pi.jsonl").to_owned();

    world.write(PI_FILE, log + &lines(&[pi_name("Mango stocktake")]), 1);
    world.start();
    until_titled(&world, "pi", PI_KEY, Some("Mango stocktake")).await;
    append(&world, PI_FILE, &[pi_name("")]);
    until_titled(&world, "pi", PI_KEY, None).await;
}

#[tokio::test]
async fn a_hub_that_does_not_save_titles_is_sent_none() {
    let mut world = World::with_a_dashboard_open().await;
    let log = include_str!("fixtures/claude-code.jsonl").to_owned();

    world.write(
        &claude_file(),
        log + &lines(&[claude_title("Mango stocktake")]),
        1,
    );
    world.start();
    world
        .until_collected(&[key("claude-code", FIXTURE_ID, None)])
        .await;
    append(
        &world,
        &claude_file(),
        &[
            json!({"type":"user","sessionId":FIXTURE_ID,"cwd":"/orchard",
            "message":{"role":"user","content":"And the kiwis"}}),
        ],
    );
    world
        .until("the next prompt arrives", |state| {
            state.stored[&key("claude-code", FIXTURE_ID, None)]
                .text
                .contains("And the kiwis")
        })
        .await;
    assert!(world.state().titles.is_empty());
}
