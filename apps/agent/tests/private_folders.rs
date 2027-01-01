#[path = "support/pipe.rs"]
mod pipe;
#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::process::Stdio;
use std::time::Duration;

use pipe::Pipe;
use serde_json::{Value, json};
use support::{World, key};

const PUBLIC: &str = "11111111-1111-4111-8111-111111111111";
const LONGEST_TIME_BETWEEN_CHECKS: Duration = Duration::from_secs(1);
const LOG_SETTLES_AFTER: Duration = Duration::from_millis(2_100);
const CODEX_NAMES: &str = ".codex/session_index.jsonl";
const LATER: &str = "22222222-2222-4222-8222-222222222222";
const KIMI: &str = include_str!("fixtures/activity/kimi-code.jsonl");
const GROK: &str = include_str!("fixtures/activity/grok-build.jsonl");
const GROK_INDEX: &str = include_str!("fixtures/activity/grok-build.sql");
const OPENCODE: &str = include_str!("fixtures/activity/opencode.sql");

fn numbered(number: usize) -> String {
    format!("aaaaaaaa-aaaa-4aaa-8aaa-{number:012}")
}

fn codex_path(id: &str) -> String {
    format!(".codex/sessions/2026/12/rollout-2026-12-20T00-00-00-{id}.jsonl")
}

fn lines(rows: &[Value]) -> String {
    rows.iter().map(|row| format!("{row}\n")).collect()
}

fn codex(id: &str, folder: Option<&str>, parent: Option<&str>) -> String {
    lines(&[
        json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta",
            "payload":{"id":id,"cwd":folder,"parent_thread_id":parent}}),
        json!({"timestamp":"2026-12-20T00:00:01Z","type":"response_item","payload":{
            "type":"message","role":"user","content":[{"type":"input_text","text":format!("Prune {id}")}]}}),
    ])
}

fn claude_row(id: &str, folder: &str, text: &str) -> Value {
    json!({"type":"user","sessionId":id,"cwd":folder,"timestamp":"2026-12-20T10:02:00.000Z",
        "message":{"role":"user","content":text}})
}

fn claude_path(id: &str) -> String {
    format!(".claude/projects/fruit/{id}.jsonl")
}

fn append(world: &World, path: &str, row: &Value) {
    fs::OpenOptions::new()
        .append(true)
        .open(world.path(path))
        .unwrap()
        .write_all(lines(std::slice::from_ref(row)).as_bytes())
        .unwrap();
}

fn codex_name(id: &str, name: &str) -> Value {
    json!({"id":id,"thread_name":name,"updated_at":"2026-12-24T16:30:00Z"})
}

fn noise(seed: usize) -> String {
    (0..4_000)
        .map(|index| {
            format!(
                "{:x} ",
                (index + 1) * (seed + 7) * 2_654_435_761 % 4_294_967_291
            )
        })
        .collect()
}

fn field(number: u8, contents: &str) -> String {
    let length = u8::try_from(contents.len()).unwrap();

    assert!(length < 0x80);
    format!(
        "{}{}{contents}",
        char::from(number << 3 | 2),
        char::from(length)
    )
}

fn database(world: &World, path: &str) -> rusqlite::Connection {
    let path = world.path(path);

    fs::create_dir_all(path.parent().unwrap()).unwrap();
    rusqlite::Connection::open(path).unwrap()
}

async fn run(world: &World, arguments: &[&str]) {
    let status = world.command(arguments).status().await.unwrap();

    assert!(status.success(), "{arguments:?}");
}

fn never_received(world: &World, text: &str) {
    assert!(
        !world
            .state()
            .received
            .iter()
            .any(|message| message.contains(text)),
        "the hub received {text}"
    );
}

fn facts(world: &World) -> std::path::PathBuf {
    world.path(if cfg!(target_os = "macos") {
        "Library/Application Support/FleetFrog-dev/session-folders.json"
    } else {
        ".local/state/fleetfrog-dev/session-folders.json"
    })
}

#[tokio::test]
async fn nothing_about_a_private_folders_sessions_reaches_the_hub() {
    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let link = world.text_path("shortcut");
    let worktree = world.text_path("trees/acme-topic");
    let monorepo_tree = world.text_path("trees/shared-topic");

    fs::create_dir_all(&elsewhere).unwrap();
    world.repository("clients/acme", None);
    symlink(&private, &link).unwrap();
    fs::create_dir_all(world.path("trees")).unwrap();
    world.git("clients/acme", &["worktree", "add", "-q", &worktree]);
    world.repository("shared", None);
    fs::create_dir_all(world.path("shared/secret")).unwrap();
    world.git("shared", &["worktree", "add", "-q", &monorepo_tree]);
    fs::create_dir_all(world.path("trees/shared-topic/secret")).unwrap();

    world.repository("plugin", None);
    world.repository("app", None);
    world.git(
        "app",
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "--quiet",
            "add",
            &world.text_path("plugin"),
            "plugin",
        ],
    );
    world.git("app", &["commit", "-qm", "Add the plugin"]);

    let app_tree = world.text_path("trees/app-topic");
    let plugin_tree = world.text_path("trees/plugin-topic");

    world.git("app", &["worktree", "add", "-q", &app_tree]);
    world.git(
        "trees/app-topic",
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "--quiet",
            "update",
            "--init",
        ],
    );
    world.git("app/plugin", &["worktree", "add", "-q", &plugin_tree]);

    let nested_tree = format!("{app_tree}/plugin-topic");
    let endless = world.text_path("endless");

    world.git(
        "trees/app-topic/plugin",
        &["worktree", "add", "-q", &nested_tree],
    );
    fs::create_dir_all(format!("{endless}/inner/.git/worktrees/outer")).unwrap();
    fs::write(
        format!("{endless}/.git"),
        format!("gitdir: {endless}/inner/.git/worktrees/outer\n"),
    )
    .unwrap();

    let dangling = world.text_path("dangling");
    let emptied = world.text_path(".t3/worktrees/acme/recreated-without-git");

    symlink(world.path("unmounted/acme"), &dangling).unwrap();
    fs::create_dir_all(&emptied).unwrap();

    let inside = numbered(0);
    let folders = [
        private.clone(),
        format!("{private}/src/deleted"),
        link.clone(),
        worktree.clone(),
        format!("{worktree}/src"),
        format!("{monorepo_tree}/secret"),
        world.text_path(".t3/worktrees/acme/deleted-before-anyone-looked"),
        format!("{app_tree}/plugin/src"),
        plugin_tree,
        nested_tree,
        endless,
        dangling,
        emptied,
    ];

    for (number, folder) in folders.iter().enumerate() {
        let id = numbered(number);

        world.write(&codex_path(&id), codex(&id, Some(folder), None), 20);
    }

    let child = numbered(20);
    let parent = numbered(21);
    let child_of_parent = numbered(22);
    let unnamed = numbered(23);
    let claude = numbered(24);
    let claude_parent = numbered(25);

    for (id, folder, of) in [
        (&child, Some(&elsewhere), Some(&inside)),
        (&parent, Some(&elsewhere), None),
        (&child_of_parent, Some(&private), Some(&parent)),
        (&unnamed, None, None),
    ] {
        world.write(
            &codex_path(id),
            codex(id, folder.map(String::as_str), of.map(String::as_str)),
            20,
        );
    }

    let fork = numbered(26);

    world.write(
        &codex_path(&fork),
        lines(&[
            json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta",
                "payload":{"id":fork,"cwd":elsewhere,"forked_from_id":inside}}),
            claude_row(&fork, &elsewhere, "Copied from the original"),
        ]),
        20,
    );
    world.write(
        &claude_path(&claude),
        lines(&[claude_row(&claude, &private, "Graft it")]),
        20,
    );
    world.write(
        &claude_path(&claude_parent),
        lines(&[claude_row(&claude_parent, &elsewhere, "Send a helper")]),
        20,
    );
    world.write(
        &format!(".claude/projects/fruit/{claude_parent}/subagents/agent-a1.jsonl"),
        lines(&[claude_row(&claude_parent, &private, "Help")]),
        20,
    );
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&format!("{private}-archive")), None),
        30,
    );
    world.write(
        &codex_path(LATER),
        codex(LATER, Some(&monorepo_tree), Some(PUBLIC)),
        40,
    );

    world.write(
        CODEX_NAMES,
        lines(
            &(0..folders.len())
                .chain([20, 21, 22, 23, 26])
                .map(|number| codex_name(&numbered(number), "Private name"))
                .chain([codex_name(PUBLIC, "Public name")])
                .collect::<Vec<_>>(),
        ),
        20,
    );
    append(
        &world,
        &claude_path(&claude),
        &json!({"type":"custom-title","customTitle":"Private name","sessionId":claude}),
    );
    world.state().configuration["savesSessionTitles"] = json!(true);

    run(&world, &["agent", "deny", "sessions", &link]).await;
    run(
        &world,
        &[
            "agent",
            "deny",
            "sessions",
            &world.text_path("shared/secret"),
        ],
    )
    .await;
    run(
        &world,
        &["agent", "deny", "sessions", &world.text_path("app/plugin")],
    )
    .await;
    world.start();
    world
        .until("both shared sessions are counted", |state| {
            state.counts[0]["collected"] == 2
        })
        .await;

    assert_eq!(
        world.state().counts,
        json!([
            {"tool":"codex","found":2,"collected":2},
            {"tool":"claude-code","found":0,"collected":0}
        ])
    );
    world
        .until("the shared session's name arrives", |state| {
            state.titles
                == [json!({"tool":"codex","titles":[{"session":PUBLIC,"title":"Public name"}]})]
        })
        .await;
    never_received(&world, "aaaaaaaa-aaaa-4aaa-8aaa");
    never_received(&world, "Private name");
}

#[tokio::test]
async fn a_private_folder_in_claude_progress_keeps_the_session_here() {
    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let shared = world.text_path("work");
    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&shared).unwrap();
    let id = numbered(1);
    world.write(
        &claude_path(&id),
        lines(&[
            claude_row(&id, &shared, "Private request"),
            json!({"type":"progress","data":{"type":"agent_progress","message":{
            "type":"assistant","cwd":private,"message":{"role":"assistant","id":"private-report",
                "usage":{"input_tokens":5,"output_tokens":3}}}}}),
        ]),
        2,
    );
    world.write(
        &claude_path(PUBLIC),
        lines(&[claude_row(PUBLIC, &shared, "What is shared?")]),
        1,
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until_collected(&[key("claude-code", PUBLIC, None)])
        .await;
    world
        .until("only the shared session is counted", |state| {
            state.counts[1]["found"] == 1
        })
        .await;
    never_received(&world, &id);
    never_received(&world, "private-report");
}

#[tokio::test]
async fn a_name_given_after_a_session_moves_into_a_private_folder_stays_here() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let uploading = numbered(1);

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&elsewhere), None),
        0,
    );
    world.state().configuration["savesSessionTitles"] = json!(true);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world.until_collected(&[key("codex", PUBLIC, None)]).await;

    world.state().bytes_per_second = Some(200_000);
    world.write(
        &claude_path(&uploading),
        lines(
            &(0..40)
                .map(|row| claude_row(&uploading, &elsewhere, &noise(row)))
                .chain([
                    json!({"type":"custom-title","customTitle":"Long notes","sessionId":uploading}),
                ])
                .collect::<Vec<_>>(),
        ),
        0,
    );
    world
        .until("part of the long session arrives", |state| {
            state
                .stored
                .contains_key(&key("claude-code", &uploading, None))
        })
        .await;
    append(
        &world,
        &codex_path(PUBLIC),
        &json!({"timestamp":"2026-12-20T00:00:02Z","type":"turn_context","payload":{"cwd":private}}),
    );
    world.write(CODEX_NAMES, lines(&[codex_name(PUBLIC, "Private name")]), 0);
    world.state().bytes_per_second = None;
    world
        .until("the long session's title arrives", |state| {
            state
                .titles
                .iter()
                .any(|sent| sent["tool"] == "claude-code")
        })
        .await;

    never_received(&world, "Private name");
}

#[tokio::test]
async fn a_session_that_moves_into_a_private_folder_sends_nothing_more() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let moving = claude_path(PUBLIC);

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.write(
        &moving,
        lines(&[claude_row(PUBLIC, &elsewhere, "Water the seedlings")]),
        0,
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until_collected(&[key("claude-code", PUBLIC, None)])
        .await;
    let before = world.stored(&key("claude-code", PUBLIC, None)).text;

    append(
        &world,
        &moving,
        &claude_row(PUBLIC, &private, "First secret"),
    );
    append(
        &world,
        &moving,
        &claude_row(PUBLIC, &elsewhere, "Second secret"),
    );
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 0);
    world.until_collected(&[key("codex", LATER, None)]).await;

    never_received(&world, "secret");
    assert_eq!(world.stored(&key("claude-code", PUBLIC, None)).text, before);
}

#[tokio::test]
async fn a_session_that_moves_while_it_waits_to_be_sent_stays_here() {
    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let moving = claude_path(PUBLIC);

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.write(
        &moving,
        lines(&[claude_row(PUBLIC, &elsewhere, "Water the seedlings")]),
        0,
    );
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 20);
    world.state().bytes_per_second = Some(400);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();

    tokio::time::timeout(Duration::from_secs(20), async {
        while !facts(&world).exists() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    append(&world, &moving, &claude_row(PUBLIC, &private, "A secret"));
    world.until_collected(&[key("codex", LATER, None)]).await;

    never_received(&world, "A secret");
    assert!(
        !world
            .state()
            .stored
            .contains_key(&key("claude-code", PUBLIC, None))
    );
}

#[tokio::test]
async fn a_same_size_rewrite_with_the_old_modification_time_can_make_a_session_private() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("projects/fig");
    let path = claude_path(PUBLIC);
    let text = |folder: &str| {
        lines(&[
            claude_row(PUBLIC, &elsewhere, "Public"),
            claude_row(PUBLIC, folder, "Next"),
        ])
    };
    assert_eq!(text(&private).len(), text(&elsewhere).len());
    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.write(&path, text(&elsewhere), 60);
    let log = world.path(&path);
    let modified = fs::metadata(&log).unwrap().modified().unwrap();
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until_collected(&[key("claude-code", PUBLIC, None)])
        .await;
    world
        .until("the session is counted", |state| {
            state.counts[1]["collected"] == 1
        })
        .await;

    fs::write(&log, text(&private)).unwrap();
    fs::File::options()
        .append(true)
        .open(&log)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    world.check_again();
    world
        .until("the session is no longer shared", |state| {
            state.counts[1]["found"] == 0
        })
        .await;
    never_received(&world, &private);
}

#[tokio::test]
async fn a_session_rewritten_with_a_private_folder_far_from_its_end_stays_here() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("projects/fig");
    let path = claude_path(PUBLIC);
    let text = |folder: &str, said: &str| {
        lines(&[
            claude_row(PUBLIC, &elsewhere, "Water the seedlings"),
            claude_row(PUBLIC, folder, said),
            claude_row(PUBLIC, &elsewhere, &"mango ".repeat(20_000)),
        ])
    };
    let before = text(&elsewhere, "Not hidden");
    let after = text(&private, "One secret");

    assert_eq!(before.len(), after.len());
    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.write(&path, before, 5);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until_collected(&[key("claude-code", PUBLIC, None)])
        .await;

    let more = lines(&[claude_row(PUBLIC, &elsewhere, "One more line")]);

    fs::write(world.path(&path), after + &more).unwrap();
    world.check_again();
    world
        .until("the session is no longer counted", |state| {
            state.counts[1]["found"] == 0
        })
        .await;

    never_received(&world, "One secret");
    never_received(&world, "One more line");
}

#[tokio::test]
async fn a_local_exclusion_keeps_the_path_of_a_disconnected_drive_and_warns() {
    let world = World::new().await;
    let path = world.text_path("unmounted/work ");
    let output = world
        .command(&["agent", "deny", "sessions", &path, "--json"])
        .stdout(std::process::Stdio::piped())
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap()["missing"],
        true
    );
    let saved: Value =
        serde_json::from_slice(&fs::read(world.path("config/private-folders.json")).unwrap())
            .unwrap();
    assert_eq!(saved["folders"][0]["path"], path);
}

#[tokio::test]
async fn allowing_the_new_target_reports_the_link_that_still_excludes_it() {
    let world = World::new().await;
    let link = world.text_path("current");
    let original = world.text_path("original");
    let other = world.text_path("other");
    fs::create_dir(&original).unwrap();
    fs::create_dir(&other).unwrap();
    symlink(&original, &link).unwrap();
    run(&world, &["agent", "deny", "sessions", &link]).await;
    fs::remove_file(&link).unwrap();
    symlink(&other, &link).unwrap();
    run(&world, &["agent", "deny", "sessions", &link]).await;
    let output = world
        .command(&["agent", "allow", "sessions", &other, "--json"])
        .stderr(std::process::Stdio::piped())
        .output()
        .await
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8(output.stderr).unwrap().contains(&link));
}

#[tokio::test]
async fn excluding_a_retargeted_link_keeps_both_destinations_private() {
    let mut world = World::new().await;
    let link = world.text_path("current");
    for index in [1, 2] {
        let folder = world.text_path(&format!("clients/{index}"));
        fs::create_dir_all(&folder).unwrap();
        symlink(&folder, &link).unwrap();
        run(&world, &["agent", "deny", "sessions", &link]).await;
        fs::remove_file(&link).unwrap();
        let id = numbered(index);
        world.write(&codex_path(&id), codex(&id, Some(&folder), None), 20);
    }
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some("/orchard"), None),
        30,
    );
    world.start();
    world.until_collected(&[key("codex", PUBLIC, None)]).await;
    world.stop().await;
    never_received(&world, &numbered(1));
    never_received(&world, &numbered(2));
}

#[tokio::test]
async fn a_broken_link_is_not_judged_by_where_it_used_to_lead() {
    let mut world = World::new().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let link = world.text_path("current");
    let through_link = numbered(1);

    fs::create_dir_all(format!("{private}/plan")).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    symlink(&elsewhere, &link).unwrap();
    world.write(&codex_path(PUBLIC), codex(PUBLIC, Some(&link), None), 20);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world.until_collected(&[key("codex", PUBLIC, None)]).await;
    world.stop().await;

    fs::remove_file(&link).unwrap();
    symlink(format!("{private}/plan"), &link).unwrap();
    fs::remove_dir(format!("{private}/plan")).unwrap();
    world.write(
        &codex_path(&through_link),
        codex(&through_link, Some(&link), None),
        20,
    );
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 30);
    world.start();
    world.until_collected(&[key("codex", LATER, None)]).await;

    never_received(&world, &through_link);
}

#[tokio::test]
async fn a_worktree_and_a_parent_session_are_remembered_after_they_are_deleted() {
    let mut world = World::new().await;
    let elsewhere = world.text_path("work");
    let worktree = world.text_path("trees/topic");
    let [in_worktree, parent, child] = [1, 2, 3].map(numbered);

    fs::create_dir_all(&elsewhere).unwrap();
    fs::create_dir_all(world.path("trees")).unwrap();
    world.repository("clients/acme", None);
    world.git("clients/acme", &["worktree", "add", "-q", &worktree]);
    world.write(
        &codex_path(&in_worktree),
        codex(&in_worktree, Some(&worktree), None),
        20,
    );
    world.write(
        &codex_path(&parent),
        codex(&parent, Some(&world.text_path("clients/acme")), None),
        20,
    );
    world.write(
        &codex_path(&child),
        codex(&child, Some(&elsewhere), Some(&parent)),
        20,
    );
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&elsewhere), None),
        20,
    );
    run(
        &world,
        &[
            "agent",
            "deny",
            "sessions",
            &world.text_path("clients/acme"),
        ],
    )
    .await;
    world.start();
    world.until_collected(&[key("codex", PUBLIC, None)]).await;
    world.stop().await;

    fs::remove_file(world.path(&codex_path(&parent))).unwrap();
    world.git("clients/acme", &["worktree", "remove", &worktree]);
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 30);
    world.start();
    world.until_collected(&[key("codex", LATER, None)]).await;

    never_received(&world, "aaaaaaaa-aaaa-4aaa-8aaa");
}

#[tokio::test]
async fn allowing_a_folder_again_sends_its_sessions_while_a_damaged_list_sends_none() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let session = numbered(1);
    let list = world.path("config/private-folders.json");

    fs::create_dir_all(&private).unwrap();
    world.write(
        &codex_path(&session),
        codex(&session, Some(&private), None),
        20,
    );
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some("/orchard"), None),
        20,
    );
    fs::write(&list, "{").unwrap();
    world.start();
    world
        .until("the agent reports", |state| !state.reports.is_empty())
        .await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(world.state().stored.is_empty());
    assert!(
        !world
            .command(&["agent", "deny", "sessions", &private])
            .status()
            .await
            .unwrap()
            .success()
    );

    fs::remove_file(&list).unwrap();
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.until_collected(&[key("codex", PUBLIC, None)]).await;
    never_received(&world, &session);

    run(&world, &["agent", "allow", "sessions", &private]).await;
    world.until_collected(&[key("codex", &session, None)]).await;
}

#[tokio::test]
async fn a_damaged_list_keeps_the_names_of_large_folders_here() {
    let mut world = World::new_in(std::path::Path::new("/var/tmp")).await;

    fs::write(world.path("config/private-folders.json"), "{").unwrap();
    world.start();
    world
        .until("the agent reports", |state| !state.reports.is_empty())
        .await;
    world.send(json!({"_tag": "MeasureDiskUse", "requestId": "damaged"}));
    world
        .until("the disk is measured", |state| !state.disk_use.is_empty())
        .await;

    let measured = world.state().disk_use[0]["use"].clone();
    assert!(measured["groups"].is_array(), "{measured}");
    assert!(measured["largeItems"].is_null(), "{measured}");
}

#[tokio::test]
async fn choosing_a_folder_stops_an_upload_under_way() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let uploading = numbered(1);
    let last = "the last thing said";

    fs::create_dir_all(&private).unwrap();

    world.write(
        &claude_path(&uploading),
        lines(
            &(0..40)
                .map(|row| claude_row(&uploading, &private, &noise(row)))
                .chain([claude_row(&uploading, &private, last)])
                .collect::<Vec<_>>(),
        ),
        20,
    );
    world.state().bytes_per_second = Some(200_000);
    world.start();
    world
        .until("part of the session arrives", |state| {
            state
                .stored
                .contains_key(&key("claude-code", &uploading, None))
        })
        .await;
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.state().bytes_per_second = None;
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some("/orchard"), None),
        20,
    );
    world.until_collected(&[key("codex", PUBLIC, None)]).await;

    never_received(&world, last);
}

fn codex_meta(id: &str, folder: &str, related: Value) -> Value {
    let mut payload = json!({"id":id,"cwd":folder});

    payload
        .as_object_mut()
        .unwrap()
        .extend(related.as_object().unwrap().clone());
    json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta","payload":payload})
}

fn codex_prompt(text: &str) -> Value {
    json!({"timestamp":"2026-12-20T00:00:01Z","type":"response_item","payload":{
        "type":"message","role":"user","content":[{"type":"input_text","text":text}]}})
}

fn codex_moves_to(folder: &str) -> Value {
    json!({"timestamp":"2026-12-20T00:00:02Z","type":"turn_context","payload":{"cwd":folder}})
}

async fn upload_stops_once(case: &str) {
    let uploading = numbered(1);
    let related = numbered(2);
    let subagent = format!(".claude/projects/fruit/{uploading}/subagents/agent-a1.jsonl");
    let last = "the last thing said";

    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let is_claude = case.contains("Claude");
    let is_fork = case.contains("fork");
    let related_path = if is_claude {
        subagent.clone()
    } else {
        codex_path(&related)
    };
    let related_starts_in = |folder: &str| {
        if is_claude {
            claude_row(&uploading, folder, "Help")
        } else if is_fork {
            codex_meta(&related, folder, json!({}))
        } else {
            codex_meta(&related, folder, json!({"parent_thread_id":uploading}))
        }
    };

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    if case.ends_with("moves") {
        world.write(
            &related_path,
            lines(&[related_starts_in(&elsewhere), codex_prompt("Help")]),
            20,
        );
    }

    let texts = (0..40).map(noise).chain([last.to_owned()]);

    if is_claude {
        world.write(
            &claude_path(&uploading),
            lines(
                &texts
                    .map(|text| claude_row(&uploading, &elsewhere, &text))
                    .collect::<Vec<_>>(),
            ),
            5,
        );
    } else {
        let origin = if is_fork {
            json!({"forked_from_id":related})
        } else {
            json!({})
        };

        world.write(
            &codex_path(&uploading),
            lines(
                &std::iter::once(codex_meta(&uploading, &elsewhere, origin))
                    .chain(texts.map(|text| codex_prompt(&text)))
                    .collect::<Vec<_>>(),
            ),
            5,
        );
    }
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.state().bytes_per_second = Some(200_000);
    world.start();

    let tool = if is_claude { "claude-code" } else { "codex" };

    world
        .until("part of the session arrives", |state| {
            state.stored.contains_key(&key(tool, &uploading, None))
        })
        .await;
    if case.ends_with("starts") {
        world.write(&related_path, lines(&[related_starts_in(&private)]), 0);
    } else if is_claude {
        append(&world, &related_path, &related_starts_in(&private));
    } else {
        append(&world, &related_path, &codex_moves_to(&private));
    }
    tokio::time::sleep(LONGEST_TIME_BETWEEN_CHECKS).await;
    world.state().bytes_per_second = None;
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 0);
    world.until_collected(&[key("codex", LATER, None)]).await;

    assert!(
        !world
            .state()
            .received
            .iter()
            .any(|message| message.contains(last)),
        "the upload continued after {case}"
    );
}

#[tokio::test]
async fn an_upload_stops_once_a_related_session_works_in_a_private_folder() {
    tokio::join!(
        upload_stops_once("a Claude Code subagent starts"),
        upload_stops_once("a Claude Code subagent moves"),
        upload_stops_once("a Codex subagent starts"),
        upload_stops_once("a Codex subagent moves"),
        upload_stops_once("the original of a fork moves"),
    );
}

#[tokio::test]
async fn a_worktree_stays_here_while_its_main_checkout_is_unknown() {
    let mut world = World::new().await;
    let [
        separate,
        later,
        hidden_git,
        in_removed,
        in_unreadable,
        in_recovered,
        in_managed,
    ] = [1, 2, 3, 4, 5, 6, 7].map(numbered);
    let trees = [
        "topic",
        "topic-two",
        "nested",
        "bare",
        "removed",
        "unreadable",
        "recovered",
    ]
    .map(|tree| world.text_path(&format!("trees/{tree}")));
    let [
        topic,
        second_topic,
        nested,
        bare,
        removed,
        unreadable,
        recovered,
    ] = &trees;

    let managed = world.text_path(".t3/worktrees/recovered/managed");
    let in_secret = |checkout: &str| format!("{checkout}/secret");

    for folder in [
        "trees",
        "stores/nested",
        "clients/acme",
        "clients/nested",
        "projects/recovered",
    ] {
        fs::create_dir_all(world.path(folder)).unwrap();
    }
    for (checkout, store, tree) in [
        ("clients/acme", "stores/acme.git", topic),
        ("clients/nested", "stores/nested/.git", nested),
        ("projects/recovered", "stores/recovered.git", recovered),
    ] {
        world.git(
            checkout,
            &["init", "-q", "--separate-git-dir", &world.text_path(store)],
        );
        world.git(checkout, &["commit", "-q", "--allow-empty", "-m", "Plant"]);
        world.git(checkout, &["worktree", "add", "-q", tree]);
    }
    world.git("clients/acme", &["worktree", "add", "-q", second_topic]);
    world.git("clients/acme", &["worktree", "add", "-q", removed]);
    world.repository("clients/plain", None);
    world.git("clients/plain", &["worktree", "add", "-q", unreadable]);
    fs::set_permissions(
        format!("{unreadable}/.git"),
        fs::Permissions::from_mode(0o000),
    )
    .unwrap();
    world.repository("open", None);
    world.git(
        "open",
        &[
            "clone",
            "-q",
            "--bare",
            ".",
            &world.text_path("stores/open.git"),
        ],
    );
    world.git("stores/open.git", &["worktree", "add", "-q", bare]);

    let open = world.text_path("open");
    let in_open = LATER.replace('2', "4");
    let set_git_mode = |mode| {
        fs::set_permissions(format!("{open}/.git"), fs::Permissions::from_mode(mode)).unwrap();
    };

    world.git("projects/recovered", &["worktree", "add", "-q", &managed]);
    fs::write(world.path("stores/nested/.DS_Store"), "").unwrap();
    fs::write(
        world.path("stores/recovered.git/config.worktree"),
        format!(
            "[core]\n\tworktree = {}\n",
            world.text_path("projects/recovered")
        ),
    )
    .unwrap();
    set_git_mode(0o000);
    for (id, folder) in [
        (&in_open, &open),
        (&separate, topic),
        (&hidden_git, nested),
        (&in_removed, removed),
        (&in_unreadable, unreadable),
        (&in_recovered, &in_secret(recovered)),
        (&in_managed, &in_secret(&managed)),
        (&PUBLIC.to_owned(), bare),
    ] {
        world.write(&codex_path(id), codex(id, Some(folder), None), 20);
    }
    for private in ["clients", "projects/recovered/secret"] {
        run(
            &world,
            &["agent", "deny", "sessions", &world.text_path(private)],
        )
        .await;
    }
    world.start();
    world
        .until_collected(&[key("codex", PUBLIC, None), key("codex", &in_open, None)])
        .await;
    set_git_mode(0o755);
    world.stop().await;

    let mut remembered: Value = serde_json::from_slice(&fs::read(facts(&world)).unwrap()).unwrap();
    remembered.as_object_mut().unwrap().retain(|name, _| {
        ["checked_progress", "files", "places", "unplaced"].contains(&name.as_str())
    });
    for (folder, git_directory) in [
        (topic.clone(), "acme.git/worktrees/topic"),
        (removed.clone(), "acme.git/worktrees/removed"),
        (in_secret(recovered), "recovered.git/worktrees/recovered"),
        (in_secret(&managed), "recovered.git/worktrees/managed"),
    ] {
        remembered["places"][&folder] =
            json!([folder, world.text_path(&format!("stores/{git_directory}"))]);
    }
    for tree in [removed, unreadable, recovered, &managed] {
        fs::remove_dir_all(tree).unwrap();
    }
    fs::write(facts(&world), remembered.to_string()).unwrap();
    world.write(
        &codex_path(&later),
        codex(&later, Some(second_topic), None),
        20,
    );
    world.write(&codex_path(LATER), codex(LATER, Some(bare), None), 30);
    world.start();
    world.until_collected(&[key("codex", LATER, None)]).await;
    world.stop().await;

    world.git("clients/acme", &["worktree", "remove", topic]);
    append(
        &world,
        &codex_path(&separate),
        &codex_prompt("Said after the worktree was removed"),
    );
    let last = numbered(9).replace("aaaaaaaa", "33333333");
    world.write(&codex_path(&last), codex(&last, Some(bare), None), 40);
    world.start();
    world.until_collected(&[key("codex", &last, None)]).await;

    never_received(&world, "aaaaaaaa-aaaa-4aaa-8aaa");
}

#[tokio::test]
async fn a_kimi_code_upload_stops_once_its_session_moves_into_a_private_folder() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let session = numbered(1);
    let folder = format!(".kimi-code/sessions/wd/session_{session}");
    let state = format!("{folder}/state.json");
    let last = "the last thing said";
    let prompt = |text: String| {
        json!({"type":"context.append_message","agentId":"main","time":1_797_600_000_000_u64,
            "message":{"role":"user","content":[{"type":"text","text":text}],"toolCalls":[],
                "origin":{"kind":"user"}}})
    };

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.collect(&["kimi-code", "codex"]);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.write(
        &state,
        json!({"id":session,"cwd":elsewhere}).to_string(),
        20,
    );
    world.write(
        &format!("{folder}/agents/main/wire.jsonl"),
        lines(
            &std::iter::once(json!({"type":"metadata","protocol_version":"1.5",
                "created_at":1_797_600_000_000_u64,"min_protocol_version":"1.5"}))
            .chain((0..40).map(noise).chain([last.to_owned()]).map(prompt))
            .collect::<Vec<_>>(),
        ),
        5,
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    tokio::time::sleep(LOG_SETTLES_AFTER).await;
    world.state().bytes_per_second = Some(200_000);
    world.start();
    world
        .until("part of the session arrives", |state| {
            state.stored.contains_key(&key("kimi-code", &session, None))
        })
        .await;
    world.write(&state, json!({"id":session,"cwd":private}).to_string(), 0);
    tokio::time::sleep(LONGEST_TIME_BETWEEN_CHECKS).await;
    world.state().bytes_per_second = None;
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 0);
    world.until_collected(&[key("codex", LATER, None)]).await;

    never_received(&world, last);
}

#[tokio::test]
async fn activity_and_titles_stay_here_once_a_subagent_works_in_a_private_folder() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let [first, parent] = [1, 2].map(numbered);

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    {
        let mut state = world.state();
        state.takes_activity = true;
        state.configuration["savesSessionTitles"] = json!(true);
        state.bytes_per_second = Some(300);
    }
    world.write(
        &codex_path(&first),
        codex(&first, Some(&elsewhere), None),
        1,
    );
    world.write(
        &codex_path(&parent),
        codex(&parent, Some(&elsewhere), None),
        2,
    );
    world.write(
        CODEX_NAMES,
        lines(&[codex_name(&parent, "Named after the client")]),
        0,
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until("the first session is counted", |state| {
            state.counts[0]["collected"] == 1
        })
        .await;
    tokio::time::sleep(LONGEST_TIME_BETWEEN_CHECKS).await;
    world.write(
        &codex_path(&numbered(3)),
        codex(&numbered(3), Some(&private), Some(&parent)),
        0,
    );
    world.until_collected(&[key("codex", &parent, None)]).await;
    world.state().bytes_per_second = None;
    world.write(&codex_path(LATER), codex(LATER, Some(&elsewhere), None), 0);
    world
        .until("the later session is described", |state| {
            state.activity.iter().any(|sent| sent["session"] == LATER)
        })
        .await;

    assert!(
        !world
            .state()
            .activity
            .iter()
            .any(|sent| sent["session"] == parent.as_str()),
        "the parent's activity was sent"
    );
    never_received(&world, "Named after the client");
}

#[tokio::test]
async fn choosing_a_folder_during_a_check_stops_the_next_batch() {
    let mut world = World::with_a_dashboard_open().await;
    let acme = world.text_path("clients/acme");
    let orchard = world.text_path("clients/orchard");
    let uploading = numbered(1);
    let slow_to_place = numbered(2);
    let pipe = Pipe::new(world.path("clients/acme/slow/.git"));

    fs::create_dir_all(&orchard).unwrap();
    world.write(
        &claude_path(&uploading),
        lines(
            &(0..40)
                .map(|row| claude_row(&uploading, &orchard, &noise(row)))
                .collect::<Vec<_>>(),
        ),
        5,
    );
    world.state().bytes_per_second = Some(200_000);
    run(&world, &["agent", "deny", "sessions", &acme]).await;
    world.start();
    world
        .until("part of the session arrives", |state| {
            state
                .stored
                .contains_key(&key("claude-code", &uploading, None))
        })
        .await;
    world.write(
        &codex_path(&slow_to_place),
        codex(&slow_to_place, Some(&format!("{acme}/slow")), None),
        0,
    );

    let check_under_way = pipe.until_read().await;

    run(&world, &["agent", "deny", "sessions", &orchard]).await;

    let sent = world.state().batches.len();

    world.state().bytes_per_second = None;
    drop(check_under_way);
    world.write(
        &codex_path(LATER),
        codex(LATER, Some(&world.text_path("work")), None),
        0,
    );
    world.until_collected(&[key("codex", LATER, None)]).await;

    assert!(
        world.state().batches[sent..]
            .iter()
            .all(|batch| batch["session"] == LATER),
        "a batch left after the folder was chosen"
    );
}

#[tokio::test]
async fn turning_collection_off_during_a_check_stops_lookups_and_counts() {
    for request in ["HistoryPositions", "ReportSessions"] {
        let mut world = World::with_a_dashboard_open().await;
        let private = world.text_path("clients/acme");
        let elsewhere = world.text_path("work");
        let slow_to_place = numbered(1);
        let pipe = Pipe::new(world.path("clients/acme/slow/.git"));

        fs::create_dir_all(&elsewhere).unwrap();
        for id in [PUBLIC, LATER] {
            world.write(&codex_path(id), codex(id, Some(&elsewhere), None), 20);
        }
        run(&world, &["agent", "deny", "sessions", &private]).await;
        world.start();
        world
            .until("both sessions are counted", |state| {
                state.counts[0]["collected"] == 2
            })
            .await;

        let is_request = |sent: &&String| *sent == request;
        let before = world.state().requests.iter().filter(is_request).count();

        if request == "HistoryPositions" {
            let new = numbered(2);

            world.write(&codex_path(&new), codex(&new, Some(&elsewhere), None), 0);
        } else {
            fs::remove_file(world.path(&codex_path(LATER))).unwrap();
        }
        world.write(
            &codex_path(&slow_to_place),
            codex(&slow_to_place, Some(&format!("{private}/slow")), None),
            0,
        );

        let check_under_way = pipe.until_read().await;

        run(&world, &["agent", "deny", "sessions"]).await;
        drop(check_under_way);
        tokio::time::sleep(Duration::from_secs(1)).await;

        assert_eq!(
            world.state().requests.iter().filter(is_request).count(),
            before,
            "{request} was sent"
        );
    }
}

#[tokio::test]
async fn a_folder_inside_a_private_one_stays_private() {
    let world = World::new().await;
    let outer = world.text_path("clients");
    let inner = world.text_path("clients/acme");

    fs::create_dir_all(&inner).unwrap();
    run(&world, &["agent", "deny", "sessions", &outer]).await;

    let output = world
        .command(&["agent", "allow", "sessions", &inner])
        .stderr(std::process::Stdio::piped())
        .output()
        .await
        .unwrap();

    assert!(!output.status.success());
    assert!(String::from_utf8(output.stderr).unwrap().contains(&outer));
    assert!(
        fs::read_to_string(world.path("config/private-folders.json"))
            .unwrap()
            .contains(&outer)
    );
}

#[tokio::test]
async fn a_private_folder_counts_while_only_unmerged_changes_name_it() {
    let mut world = World::with_a_dashboard_open().await;
    let [private, elsewhere] = ["clients/acme", "work"].map(|folder| world.text_path(folder));
    let session = numbered(1);
    let home = ".gemini/antigravity-cli";
    let workspace = |folder: &str| field(1, &field(1, &format!("file://{folder}")));
    let original = "original.db";
    let db = database(&world, original);

    for folder in [&private, &elsewhere] {
        fs::create_dir_all(folder).unwrap();
    }
    db.pragma_update(None, "journal_mode", "wal").unwrap();
    db.execute_batch("create table trajectory_metadata_blob(id text,data blob);")
        .unwrap();
    db.execute(
        "insert into trajectory_metadata_blob values('main',?1)",
        [workspace(&elsewhere).as_bytes()],
    )
    .unwrap();
    db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()))
        .unwrap();
    db.execute(
        "update trajectory_metadata_blob set data=?1",
        [workspace(&private).as_bytes()],
    )
    .unwrap();
    world.write(
        &format!("{home}/brain/{session}/.system_generated/logs/transcript_full.jsonl"),
        include_str!("fixtures/activity/antigravity.jsonl"),
        20,
    );
    for extension in ["db", "db-wal"] {
        world.write(
            &format!("{home}/conversations/{session}.{extension}"),
            fs::read(world.path(original).with_extension(extension)).unwrap(),
            20,
        );
    }
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&elsewhere), None),
        30,
    );
    world.collect(&["antigravity", "codex"]);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until("only the shared session is counted", |state| {
            state.counts
                == json!([
                    {"tool":"antigravity","found":0,"collected":0},
                    {"tool":"codex","found":1,"collected":1}
                ])
        })
        .await;

    assert_eq!(world.state().stored.len(), 1);
}

#[tokio::test]
async fn a_session_stays_private_while_the_folder_of_any_copy_is_unknown() {
    let mut world = World::with_a_dashboard_open().await;
    let [private, elsewhere] = ["clients/acme", "work"].map(|folder| world.text_path(folder));
    let session = numbered(1);
    let transcript = include_str!("fixtures/activity/antigravity.jsonl");
    let beginning: String = transcript.split_inclusive('\n').take(4).collect();
    let conversation = |home: &str| format!(".gemini/{home}/conversations/{session}.db");

    for folder in [&private, &elsewhere] {
        fs::create_dir_all(folder).unwrap();
    }
    for (home, copy) in [
        ("antigravity-cli", beginning.as_str()),
        ("antigravity", transcript),
    ] {
        world.write(
            &format!(".gemini/{home}/brain/{session}/.system_generated/logs/transcript_full.jsonl"),
            copy,
            20,
        );
    }
    let db = database(&world, &conversation("antigravity-cli"));
    let workspace = field(1, &field(1, &format!("file://{elsewhere}")));

    db.execute_batch("create table trajectory_metadata_blob(id text,data blob);")
        .unwrap();
    db.execute(
        "insert into trajectory_metadata_blob values('main',?1)",
        [workspace.as_bytes()],
    )
    .unwrap();
    world.write(&conversation("antigravity"), "not a database", 20);
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&elsewhere), None),
        30,
    );
    world.collect(&["antigravity", "codex"]);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until("only the shared session is counted", |state| {
            state.counts
                == json!([
                    {"tool":"antigravity","found":0,"collected":0},
                    {"tool":"codex","found":1,"collected":1}
                ])
        })
        .await;

    assert_eq!(world.state().stored.len(), 1);
}

#[tokio::test]
async fn every_folder_that_other_tools_record_counts() {
    let mut world = World::with_a_dashboard_open().await;
    let private = world.text_path("clients/acme");
    let elsewhere = world.text_path("work");
    let session = numbered(1);
    let kimi = format!(".kimi-code/sessions/wd/session_{session}");
    let antigravity = ".gemini/antigravity-cli";

    fs::create_dir_all(&private).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    world.collect(&[
        "kimi-code",
        "antigravity",
        "opencode",
        "grok-build",
        "codex",
    ]);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.write(
        &format!("{kimi}/state.json"),
        json!({"id":session,"cwd":elsewhere}).to_string(),
        20,
    );
    world.write(
        &format!("{kimi}/agents/main/wire.jsonl"),
        KIMI.replace("/orchard", &private),
        20,
    );
    world.write(
        &format!("{antigravity}/brain/{session}/.system_generated/logs/transcript_full.jsonl"),
        include_str!("fixtures/activity/antigravity.jsonl"),
        20,
    );

    let workspaces = [&elsewhere, &private]
        .map(|folder| field(1, &field(1, &format!("file://{folder}"))))
        .concat();
    let db = database(&world, &format!("{antigravity}/conversations/{session}.db"));

    db.execute_batch(
        "create table trajectory_metadata_blob(id text,data blob);
         create table parent_references(idx integer primary key,data blob);
         create table steps(idx integer primary key,metadata blob);
         create table gen_metadata(idx integer primary key,data blob,size integer);",
    )
    .unwrap();
    db.execute(
        "insert into trajectory_metadata_blob values('main',?1)",
        [workspaces.as_bytes()],
    )
    .unwrap();
    database(&world, ".local/share/opencode/opencode.db")
        .execute_batch(&OPENCODE.replace("/home/orchard/orchard-app", &private))
        .unwrap();
    for (project, folder, updated) in [
        ("first", &private, "2026-12-20T10:01:00.000Z"),
        ("resumed", &elsewhere, "2026-12-21T10:01:00.000Z"),
    ] {
        let root = format!(".cursor/projects/{project}");

        world.write(
            &format!("{root}/agent-transcripts/agent-{PUBLIC}/agent-{PUBLIC}.jsonl"),
            GROK,
            20,
        );
        let index = database(&world, &format!("{root}/sdk-agent-store/local/index.db"));

        index.execute_batch(GROK_INDEX).unwrap();
        index
            .execute(
                "update agents set workspace_ref=?1,updated_at=?2",
                [folder.as_str(), updated],
            )
            .unwrap();
    }
    world.write(
        &codex_path(PUBLIC),
        codex(PUBLIC, Some(&elsewhere), None),
        30,
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    world
        .until("only the shared session is counted", |state| {
            state.counts.as_array().is_some_and(|counts| {
                counts
                    .iter()
                    .map(|tool| tool["found"].as_u64())
                    .collect::<Vec<_>>()
                    == [Some(0), Some(0), Some(0), Some(0), Some(1)]
            })
        })
        .await;

    assert_eq!(
        world.state().stored.keys().collect::<Vec<_>>(),
        [&key("codex", PUBLIC, None)]
    );

    run(&world, &["agent", "allow", "sessions", &private]).await;
    world
        .until("every tool's sessions are collected", |state| {
            ["kimi-code", "antigravity", "opencode", "grok-build"]
                .iter()
                .all(|tool| state.stored.keys().any(|key| key.starts_with(tool)))
        })
        .await;
}

#[tokio::test]
async fn listing_transfer_folders_never_creates_or_rewrites_a_group() {
    let world = World::new().await;
    let file = world.path("config/transfers.json");
    let list = || world.command(&["agent", "files", "--json"]);
    let empty = list().output().await.unwrap();
    assert!(empty.status.success());
    let status: Value = serde_json::from_slice(&empty.stdout).unwrap();
    assert!(status["code"].is_null());
    assert_eq!(status["send"], json!([]));
    assert_eq!(status["receive"], json!([]));
    assert!(!file.exists());
    let folder = world.text_path("Outgoing");
    fs::create_dir(&folder).unwrap();
    let created = world
        .command(&["agent", "files", "--send", &folder, "--json"])
        .output()
        .await
        .unwrap();
    assert!(created.status.success());
    let status: Value = serde_json::from_slice(&created.stdout).unwrap();
    assert!(status["code"].is_string());
    let original = fs::File::open(&file).unwrap();
    let listed = list().output().await.unwrap();
    let status: Value = serde_json::from_slice(&listed.stdout).unwrap();
    assert!(status["code"].is_null());
    assert_eq!(status["send"], json!([folder]));
    assert_eq!(
        std::os::unix::fs::MetadataExt::ino(&original.metadata().unwrap()),
        std::os::unix::fs::MetadataExt::ino(&file.metadata().unwrap())
    );
}

async fn transfer_folders(world: &World, tier: &str) -> Value {
    let status = world
        .command(&["agent", "files", "--json"])
        .output()
        .await
        .unwrap();
    assert!(status.status.success());
    serde_json::from_slice::<Value>(&status.stdout).unwrap()[tier].take()
}

#[tokio::test]
async fn transfer_denial_warns_when_a_link_now_points_to_another_allowed_root() {
    let world = World::new().await;
    let drafts = world.text_path("Drafts");
    let shared = world.text_path("Shared");
    fs::create_dir(&drafts).unwrap();
    fs::create_dir(&shared).unwrap();
    run(
        &world,
        &["agent", "files", "--send", &drafts, "--send", &shared],
    )
    .await;
    fs::rename(&drafts, world.path("Old")).unwrap();
    symlink(&shared, &drafts).unwrap();
    let denied = world
        .command(&["agent", "deny", "send", &drafts, "--json"])
        .output()
        .await
        .unwrap();
    assert!(!denied.status.success());
    let result: Value = serde_json::from_slice(&denied.stdout).unwrap();
    assert_eq!(result["allowed"], true);
    assert_eq!(result["parent"], shared);
    assert_eq!(transfer_folders(&world, "send").await, json!([shared]));
}

#[tokio::test]
async fn transfer_denial_checks_the_current_location_on_the_first_call() {
    let world = World::new().await;
    let drafts = world.text_path("Drafts");
    let shared = world.text_path("Shared");
    let moved = world.text_path("Shared/Drafts");
    fs::create_dir(&drafts).unwrap();
    fs::create_dir(&shared).unwrap();
    run(&world, &["agent", "files", "--new"]).await;
    for tier in ["send", "receive"] {
        for folder in [&drafts, &shared] {
            run(&world, &["agent", "allow", tier, folder]).await;
        }
    }
    fs::rename(&drafts, &moved).unwrap();
    symlink(&moved, &drafts).unwrap();
    symlink(world.path(""), world.path("link")).unwrap();
    let linked = world.text_path("link/Drafts");

    for (tier, path) in [("send", &drafts), ("receive", &linked)] {
        let denied = world
            .command(&["agent", "deny", tier, path, "--json"])
            .output()
            .await
            .unwrap();
        assert!(!denied.status.success());
        let result: Value = serde_json::from_slice(&denied.stdout).unwrap();
        assert_eq!(result["allowed"], true);
        assert_eq!(result["parent"], shared);
        assert_eq!(
            result["command"],
            format!("fleetfrog agent deny {tier} {shared}")
        );
        assert_eq!(transfer_folders(&world, tier).await, json!([shared]));
    }
}

#[tokio::test]
async fn transfer_denial_removes_an_unresolvable_entry_without_claiming_access_stopped() {
    let world = World::new().await;
    let folder = world.text_path("Drafts");
    let other = world.text_path("Shared");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(&other).unwrap();
    run(
        &world,
        &["agent", "files", "--send", &folder, "--send", &other],
    )
    .await;
    fs::rename(&folder, world.path("Moved")).unwrap();
    symlink(&folder, &folder).unwrap();

    let denied = world
        .command(&["agent", "deny", "send", &folder, "--json"])
        .output()
        .await
        .unwrap();
    assert!(!denied.status.success());
    assert!(denied.stdout.is_empty());
    assert_eq!(transfer_folders(&world, "send").await, json!([other]));
    let message = String::from_utf8(denied.stderr).unwrap();
    assert!(
        message.contains("Removed the folder from the send list"),
        "{message}"
    );
    assert!(message.contains("couldn't check"), "{message}");
}

#[tokio::test]
async fn transfer_denial_removes_a_missing_parent_and_keeps_a_separate_child_entry() {
    let world = World::new().await;
    let parent = world.text_path("Shared");
    let child = world.text_path("Shared/Drafts");
    fs::create_dir_all(&child).unwrap();
    run(
        &world,
        &["agent", "files", "--receive", &parent, "--receive", &child],
    )
    .await;
    fs::rename(&parent, world.path("Moved")).unwrap();
    run(&world, &["agent", "deny", "receive", &parent]).await;
    assert_eq!(transfer_folders(&world, "receive").await, json!([child]));
}

#[tokio::test]
async fn transfer_denial_reports_a_parent_that_still_shares_the_folder() {
    let world = World::new().await;
    let parent = world.text_path("Build files");
    let child = world.text_path("Build files/drafts");
    fs::create_dir_all(&child).unwrap();
    symlink(&parent, world.text_path("link")).unwrap();
    let linked = world.text_path("link/drafts");
    run(&world, &["agent", "files", "--new"]).await;
    for tier in ["send", "receive"] {
        for folder in [&child, &parent] {
            run(&world, &["agent", "allow", tier, folder]).await;
        }
        let denied = world
            .command(&["agent", "deny", tier, &linked, "--json"])
            .output()
            .await
            .unwrap();
        let result: Value = serde_json::from_slice(&denied.stdout).unwrap();
        assert_eq!(result["allowed"], true);
        assert_eq!(result["parent"], parent);
        assert_eq!(
            result["command"],
            format!("fleetfrog agent deny {tier} '{parent}'")
        );
        assert!(!denied.status.success());
        let hidden = world.text_path("Build files/.drafts");
        let covered = world
            .command(&["agent", "deny", tier, &hidden, "--json"])
            .output()
            .await
            .unwrap();
        assert!(!covered.status.success());
        let result: Value = serde_json::from_slice(&covered.stdout).unwrap();
        assert_eq!(result["parent"], parent);
        let protected = world.text_path("Build files/.git");
        let refused = world
            .command(&["agent", "deny", tier, &protected, "--json"])
            .output()
            .await
            .unwrap();
        assert!(!refused.status.success());
        assert!(refused.stdout.is_empty());
        run(&world, &["agent", "deny", tier, &parent]).await;
        assert_eq!(transfer_folders(&world, tier).await, json!([]));
    }
}

#[tokio::test]
async fn saving_settings_does_not_leave_a_transfer_identity_in_a_shared_folder() {
    for hard_link in [false, true] {
        let world = World::new().await;
        let shared = world.text_path("Projects");
        fs::create_dir(&shared).unwrap();
        run(&world, &["agent", "files", "--new"]).await;
        let settings = world.path("config/transfers.json");
        let target = world.path("Projects/identity");
        if hard_link {
            fs::hard_link(&settings, &target).unwrap();
        } else {
            fs::rename(&settings, &target).unwrap();
            symlink(&target, &settings).unwrap();
        }
        let result = world
            .command(&["agent", "files", "--send", &shared])
            .env("FLEETFROG_CONFIG_DIR", world.path("Projects/../config"))
            .output()
            .await
            .unwrap();
        assert!(!result.status.success());
        assert!(fs::read(&settings).unwrap() == fs::read(&target).unwrap());
    }
}

#[tokio::test]
async fn removing_an_explicit_build_folder_stops_sending_it_through_its_parent() {
    let world = World::new().await;
    let parent = world.text_path("Project");
    let dist = world.text_path("Project/dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(world.path("Project/package.json"), "{}").unwrap();
    run(
        &world,
        &["agent", "files", "--send", &parent, "--send", &dist],
    )
    .await;
    run(&world, &["agent", "deny", "send", &dist]).await;
    assert_eq!(transfer_folders(&world, "send").await, json!([parent]));
}

#[tokio::test]
async fn a_linked_machine_shows_its_code_again_until_it_is_unlinked() {
    let world = World::new().await;
    let shared = world.text_path("shared");
    fs::create_dir(&shared).unwrap();
    let files = async |arguments: &[&str]| {
        let output = world
            .command(&[&["agent", "files"], arguments, &["--json"]].concat())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .await
            .unwrap();
        serde_json::from_slice::<Value>(&output.stdout)
            .map_err(|_| String::from_utf8(output.stderr).unwrap())
    };

    let error = files(&["--code"]).await.unwrap_err();
    assert!(error.contains("isn't linked"), "{error}");
    let created = files(&["--send", &shared, "--receive"]).await.unwrap()["code"].clone();
    assert!(created.as_str().unwrap().starts_with("fft2_"));
    assert_eq!(files(&["--code"]).await.unwrap()["code"], created);
    assert_eq!(files(&[]).await.unwrap()["code"], Value::Null);

    let policy_file = world.path("config/policy.json");
    let policy = fs::read(&policy_file).unwrap();
    fs::write(&policy_file, "{").unwrap();
    let error = files(&["--unlink"]).await.unwrap_err();
    assert!(error.contains("not valid"), "{error}");
    fs::write(&policy_file, policy).unwrap();
    assert_eq!(files(&["--code"]).await.unwrap()["code"], created);

    let settings = world.path("config/transfers.json");
    let moved = world.path("moved.json");
    fs::rename(&settings, &moved).unwrap();
    symlink(&moved, &settings).unwrap();
    let error = files(&["--unlink"]).await.unwrap_err();
    assert!(error.contains("remove any other links"), "{error}");
    fs::rename(&moved, &settings).unwrap();
    files(&["--unlink"]).await.unwrap();
    assert!(!settings.exists());
    let policy: Value = serde_json::from_slice(&fs::read(&policy_file).unwrap()).unwrap();
    let allowed = policy["allowedTiers"].as_array().unwrap();
    assert!(!allowed.contains(&"send".into()) && !allowed.contains(&"receive".into()));

    files(&["--send", &shared]).await.unwrap();
    let mut saved: Value = serde_json::from_slice(&fs::read(&settings).unwrap()).unwrap();
    saved.as_object_mut().unwrap().remove("code");
    fs::write(&settings, saved.to_string()).unwrap();
    let error = files(&["--code"]).await.unwrap_err();
    assert!(error.contains("fleetfrog agent files --new"), "{error}");

    files(&["--unlink"]).await.unwrap();
    assert!(!settings.exists());
    assert!(files(&["--unlink"]).await.is_err());
}
