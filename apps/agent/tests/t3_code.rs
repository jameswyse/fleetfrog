#[path = "support/pipe.rs"]
mod pipe;
#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::sync::mpsc;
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

async fn next_reply(world: &World, command: Value) -> Value {
    let answered = world.state().t3_projects.len();

    world.send(json!({"_tag": "T3Projects", "requestId": "fixture", "request": command}));
    world
        .until("T3 Code's projects are answered", |state| {
            state.t3_projects.len() > answered
        })
        .await;
    world.state().t3_projects[answered].clone()
}

#[tokio::test]
async fn projects_are_reached_only_once_allowed_and_without_leaving_a_session_open() {
    let mut world = World::new().await;
    let read = json!({"_tag": "Read", "folders": []});
    let unavailable = |reason| json!({"_tag": "Unavailable", "reason": reason});
    let sessions = world.path("sessions");

    world.program(
        "t3",
        r#"#!/bin/sh
case "$*" in
  --version) echo "t3 v0.1.19" ;;
  "mcp url --json")
    [ -e "$HOME/stopped" ] && echo "No running T3 Code server uses $HOME" >&2 && exit 1
    echo '{"url":"http://127.0.0.1:1/mcp","connect":false}' ;;
  "auth session issue --json --ttl 5m "*)
    echo "$*" >> "$HOME/sessions"
    echo '{"sessionId":"orchard-session","token":"orchard-secret"}' ;;
  "auth session revoke orchard-session") echo revoked >> "$HOME/sessions" ;;
  *) echo "$*" >> "$HOME/unexpected"; exit 1 ;;
esac
"#,
    );
    let log = world.path("agent.log");

    world.start_logging(&log);
    world
        .until("the agent connects", |state| !state.reports.is_empty())
        .await;

    assert_eq!(
        next_reply(&world, read.clone()).await,
        unavailable("NotAllowed")
    );
    assert!(!sessions.exists());

    set_permission(&world, "allow").await;
    assert_eq!(
        next_reply(&world, read.clone()).await,
        unavailable("NotRunning")
    );
    assert_eq!(
        fs::read_to_string(&sessions).unwrap(),
        "auth session issue --json --ttl 5m --label FleetFrog --scope orchestration:read\nrevoked\n"
    );

    fs::write(world.path("stopped"), "").unwrap();
    assert_eq!(next_reply(&world, read).await, unavailable("NotRunning"));
    assert_eq!(fs::read_to_string(&sessions).unwrap().lines().count(), 2);

    world.stop().await;
    assert!(!world.path("unexpected").exists());
    assert!(
        !fs::read_to_string(&log)
            .unwrap_or_default()
            .contains("orchard-secret")
    );
    assert!(
        world
            .state()
            .received
            .iter()
            .all(|message| !message.contains("orchard-secret"))
    );
}

#[tokio::test]
async fn a_server_that_updated_itself_is_reached_through_its_own_version() {
    let mut world = World::new().await;
    let read = json!({"_tag": "Read", "folders": []});
    let unavailable = |reason| json!({"_tag": "Unavailable", "reason": reason});
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    let newer = ".t3/runtime/versions/0.1.20-nightly.2/t3";
    let url = format!(r#"{{"url":"http://{address}/mcp","connect":false}}"#);

    std::thread::spawn(move || {
        for stream in server.incoming().map(Result::unwrap) {
            match path_asked_for(&stream).as_str() {
                "/api/projects" => answer(stream, "200 OK", &json!({"projects": []})),
                _ => answer(stream, "200 OK", &json!({"threads": []})),
            }
        }
    });
    world.program(
        "t3",
        &format!(
            r#"#!/bin/sh
case "$*" in
  --version) echo "t3 v0.1.19" ;;
  "mcp url --json") echo '{url}' ;;
  *)
    echo "$*" >> "$HOME/older"
    cat "$HOME/refusal" >&2
    exit 1 ;;
esac
"#
        ),
    );
    world.write(
        ".t3/userdata/server-runtime.json",
        json!({"origin": format!("http://{address}"), "serverVersion": "0.1.20-nightly.2"})
            .to_string(),
        0,
    );
    set_mode(&world, ".t3/userdata/server-runtime.json", 0o600);
    set_permission(&world, "allow").await;
    world.start();
    world
        .until("the agent connects", |state| !state.reports.is_empty())
        .await;

    for refusal in [
        "This T3 Code build does not support database migration 192_Orchard. Its latest migration is 191.",
        "Another T3 Code process owns this folder, and this CLI would change its database schema.",
    ] {
        world.write("refusal", refusal, 0);
        assert_eq!(
            next_reply(&world, read.clone()).await,
            unavailable("VersionMismatch")
        );
    }

    fs::remove_file(world.path("older")).unwrap();
    world.write(
        newer,
        format!(
            r#"#!/bin/sh
echo "$1 $2 $3" >> "$HOME/newer"
case "$*" in
  "mcp url --json") echo '{url}' ;;
  "auth session issue "*) echo '{{"sessionId":"orchard-session","token":"orchard-secret"}}' ;;
esac
"#
        ),
        0,
    );
    set_mode(&world, newer, 0o755);
    assert_eq!(
        next_reply(&world, read).await,
        json!({"_tag": "Projects", "projects": []})
    );
    world.stop().await;
    assert_eq!(
        fs::read_to_string(world.path("newer")).unwrap(),
        "mcp url --json\nauth session issue\nauth session revoke\n"
    );
    assert!(!world.path("older").exists());
}

fn set_mode(world: &World, file: &str, mode: u32) {
    fs::set_permissions(world.path(file), fs::Permissions::from_mode(mode)).unwrap();
}

#[tokio::test]
async fn stopping_during_a_read_still_ends_the_session() {
    let mut world = World::new().await;
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let sessions = world.path("sessions");

    world.program(
        "t3",
        &format!(
            r#"#!/bin/sh
case "$*" in
  --version) echo "t3 v0.1.19" ;;
  "mcp url --json") echo '{{"url":"http://{}/mcp","connect":false}}' ;;
  "auth session issue "*) echo '{{"sessionId":"orchard-session","token":"orchard-secret"}}' ;;
  "auth session revoke orchard-session") echo revoked >> "$HOME/sessions" ;;
esac
"#,
            silent.local_addr().unwrap()
        ),
    );

    set_permission(&world, "allow").await;
    world.start();
    world
        .until("the agent connects", |state| !state.reports.is_empty())
        .await;
    world.send(json!({
        "_tag": "T3Projects",
        "requestId": "fixture",
        "request": {"_tag": "Read", "folders": []},
    }));

    let (request, _) = tokio::task::spawn_blocking(move || silent.accept().unwrap())
        .await
        .unwrap();

    assert!(!sessions.exists());
    world.stop_as_a_service_does().await;
    assert_eq!(fs::read_to_string(&sessions).unwrap(), "revoked\n");
    drop(request);
}

async fn set_permission(world: &World, change: &str) {
    let changed = world
        .command(&["agent", change, "t3-projects"])
        .status()
        .await
        .unwrap();

    assert!(changed.success());
}

fn path_asked_for(stream: &TcpStream) -> String {
    let mut lines = BufReader::new(stream).lines().map(Result::unwrap);
    let request = lines.next().unwrap_or_default();

    lines.find(String::is_empty);
    request.split(' ').nth(1).unwrap_or_default().into()
}

fn answer(mut stream: TcpStream, status: &str, body: &Value) {
    let body = body.to_string();
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

#[tokio::test]
async fn a_read_that_ends_after_the_permission_is_turned_off_sends_no_projects() {
    let mut world = World::new().await;
    let folder = world.text_path("orchard-web");
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = server.local_addr().unwrap();
    let (reading, read_started) = mpsc::channel();
    let (turned_off, wait_until_off) = mpsc::channel::<()>();
    let project = json!({
        "id": "orchard",
        "title": "Orchard",
        "workspaceRoot": folder,
        "trackedFolders": [],
        "projectIcon": null,
        "faviconPath": null,
        "archivedAt": null,
        "deletedAt": null,
        "scripts": [],
        "defaultModelSelection": null,
        "defaultThreadEnvMode": null,
        "autoPull": false,
    });

    fs::create_dir_all(&folder).unwrap();
    world.program(
        "t3",
        &format!(
            r#"#!/bin/sh
case "$*" in
  --version) echo "t3 v0.1.19" ;;
  "mcp url --json") echo '{{"url":"http://{address}/mcp","connect":false}}' ;;
  "auth session issue "*) echo '{{"sessionId":"orchard-session","token":"orchard-secret"}}' ;;
esac
"#
        ),
    );
    std::thread::spawn(move || {
        for stream in server.incoming().map(Result::unwrap) {
            match path_asked_for(&stream).as_str() {
                "/api/projects" => {
                    reading.send(()).unwrap();
                    wait_until_off.recv().unwrap();
                    answer(stream, "200 OK", &json!({"projects": [project]}));
                }
                "/api/orchestration/shell?omitIdleSubagents=1" => {
                    answer(stream, "200 OK", &json!({"threads": []}));
                }
                _ => answer(stream, "404 Not Found", &Value::Null),
            }
        }
    });

    set_permission(&world, "allow").await;
    world.start();
    world
        .until("the agent connects", |state| !state.reports.is_empty())
        .await;
    world.send(json!({
        "_tag": "T3Projects",
        "requestId": "fixture",
        "request": {"_tag": "Read", "folders": [folder]},
    }));
    tokio::task::spawn_blocking(move || read_started.recv().unwrap())
        .await
        .unwrap();
    set_permission(&world, "deny").await;
    turned_off.send(()).unwrap();
    world
        .until("T3 Code's projects are answered", |state| {
            !state.t3_projects.is_empty()
        })
        .await;

    assert_eq!(
        world.state().t3_projects,
        [json!({"_tag": "Unavailable", "reason": "NotAllowed"})]
    );
    world.stop().await;
}
