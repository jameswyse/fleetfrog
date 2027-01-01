#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::collections::BTreeSet;
use std::fs;
use std::io::Write as _;
use std::os::unix::fs::symlink;

use serde_json::{Value, json};
use support::{World, key};

const KIMI: &str = include_str!("fixtures/activity/kimi-code.jsonl");
const ANTIGRAVITY: &str = include_str!("fixtures/activity/antigravity.jsonl");
const DEEPSEEK: &str = include_str!("fixtures/activity/deepseek.jsonl");
const GROK: &str = include_str!("fixtures/activity/grok-build.jsonl");
const GROK_INDEX: &str = include_str!("fixtures/activity/grok-build.sql");
const OPENCODE: &str = include_str!("fixtures/activity/opencode.sql");
const ZCODE: &str = include_str!("fixtures/activity/zcode.sql");
const GROK_SESSION: &str = "11111111-1111-4111-8111-111111111111";

fn numbered(number: usize) -> String {
    format!("aaaaaaaa-aaaa-4aaa-8aaa-{number:012}")
}

fn lines(rows: &[Value]) -> String {
    rows.iter().map(|row| format!("{row}\n")).collect()
}

fn codex_path(id: &str) -> String {
    format!(".codex/sessions/2026/12/rollout-2026-12-20T00-00-00-{id}.jsonl")
}

fn said(text: &str) -> Value {
    json!({"timestamp":"2026-12-20T00:00:01Z","type":"response_item","payload":{
        "type":"message","role":"user","content":[{"type":"input_text","text":text}]}})
}

fn codex(meta: &Value, rows: &[Value]) -> String {
    let started = json!({"timestamp":"2026-12-20T00:00:00Z","type":"session_meta","payload":meta});

    lines(&[&[started, said("Prune")], rows].concat())
}

fn called(payload: &Value) -> Value {
    json!({"timestamp":"2026-12-20T00:00:02Z","type":"response_item","payload":payload})
}

fn command(arguments: &Value) -> Value {
    called(
        &json!({"type":"function_call","name":"exec_command","call_id":"call-1",
        "arguments":arguments.to_string()}),
    )
}

fn finished(folder: &str) -> Value {
    json!({"timestamp":"2026-12-20T00:00:02Z","type":"event_msg","payload":{
        "type":"item_completed","turn_id":"turn-1",
        "item":{"type":"CommandExecution","id":"exec-1","command":["prune"],"cwd":folder,
            "status":"completed","exit_code":0}}})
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

fn folders(world: &World) -> [String; 2] {
    ["clients/acme", "work"].map(|folder| {
        let path = world.text_path(folder);

        fs::create_dir_all(&path).unwrap();
        path
    })
}

fn collect(world: &World, tools: &[&str]) {
    world.collect(tools);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
}

async fn run(world: &World, arguments: &[&str]) {
    let status = world.command(arguments).status().await.unwrap();

    assert!(status.success(), "{arguments:?}");
}

async fn until_found(world: &World, found: &[(&str, u64)]) {
    world
        .until("the sessions are counted", |state| {
            state.counts.as_array().is_some_and(|counts| {
                found.iter().all(|(tool, found)| {
                    counts
                        .iter()
                        .any(|count| count["tool"] == *tool && count["found"] == *found)
                })
            })
        })
        .await;
}

fn codex_keys(sessions: &[String]) -> BTreeSet<String> {
    sessions.iter().map(|id| key("codex", id, None)).collect()
}

#[tokio::test]
async fn a_codex_session_stays_here_once_a_command_runs_in_a_private_folder() {
    let mut world = World::with_a_dashboard_open().await;
    let [private, elsewhere] = folders(&world);
    let linked = world.text_path("linked");
    let linked_work = world.text_path("linked-work");

    fs::create_dir_all(world.path("clients/open")).unwrap();
    symlink(&private, &linked).unwrap();
    symlink(world.path("clients/open"), &linked_work).unwrap();
    fs::create_dir_all(world.path("moved")).unwrap();

    let in_work = |id: &str| json!({"id":id,"cwd":elsewhere});
    let in_folder = |folder: &str| command(&json!({"cmd":"prune","workdir":folder}));
    let in_script = |input: String| {
        called(&json!({"type":"custom_tool_call","name":"exec","call_id":"call-1","input":input}))
    };
    let mut private_rows = vec![
        finished(&private),
        finished(&format!("file://{private}/src")),
        in_folder(&private),
        in_folder("../clients/acme"),
        in_folder("~/clients/acme"),
        in_folder(&linked),
        in_script(format!(
            "await tools.exec_command({{cmd:\"prune\", workdir: {}}})",
            json!(private)
        )),
        in_script(format!(
            "await tools.exec_command({{'workdir':'{private}', cmd:`prune`}})"
        )),
        in_script(format!(
            "const workdir = \"{private}\"; await tools.exec_command({{cmd: \"prune\", workdir}})"
        )),
        in_script(format!(
            "text(`${{(await tools.exec_command({{cmd: \"prune\", workdir: \"{private}\"}})).output}}`)"
        )),
        in_script(format!(
            "const plain = last.replace(/\"/g, \"\"); await tools.exec_command({{cmd: plain, workdir: \"{private}\"}})"
        )),
        called(
            &json!({"type":"local_shell_call","call_id":"call-1","status":"completed",
            "action":{"type":"exec","command":["prune"],"working_directory":private}}),
        ),
    ];
    if world.path("CLIENTS/ACME").exists() {
        private_rows.push(in_folder(&world.text_path("CLIENTS/ACME")));
    }

    let mut private_sessions: Vec<(Value, Vec<Value>)> = private_rows
        .into_iter()
        .enumerate()
        .map(|(number, row)| (in_work(&numbered(number + 1)), vec![row]))
        .collect();
    let [through_link, beside_link, starter, helper, fork] = [51, 52, 53, 54, 55].map(numbered);

    private_sessions.extend([
        (
            json!({"id":through_link,"cwd":linked_work}),
            vec![in_folder("../acme")],
        ),
        (
            json!({"id":beside_link,"cwd":linked_work}),
            vec![in_folder("../linked")],
        ),
        (in_work(&starter), vec![]),
        (
            json!({"id":helper,"cwd":elsewhere,"parent_thread_id":starter}),
            vec![in_folder(&private)],
        ),
        (
            json!({"id":fork,"cwd":elsewhere,"forked_from_id":numbered(1)}),
            vec![],
        ),
    ]);

    let shared_rows = [
        vec![said(&format!("Is {private} tidy? workdir: \"{private}\""))],
        vec![command(&json!({"cmd":format!("cd {private} && prune")}))],
        vec![
            in_folder("trees"),
            json!({"timestamp":"2026-12-20T00:00:03Z","type":"turn_context",
                "payload":{"cwd":world.text_path("moved")}}),
        ],
        vec![called(
            &json!({"type":"function_call_output","call_id":"call-1",
            "output":json!({"workdir":private,"cwd":private}).to_string()}),
        )],
        vec![in_folder(&world.text_path("clients/acme-two"))],
    ];
    let shared: Vec<String> = (0..shared_rows.len())
        .map(|at| numbered(at + 101))
        .collect();

    for (meta, rows) in &private_sessions {
        world.write(
            &codex_path(meta["id"].as_str().unwrap()),
            codex(meta, rows),
            20,
        );
    }
    for (id, rows) in shared.iter().zip(shared_rows) {
        world.write(&codex_path(id), codex(&in_work(id), &rows), 20);
    }
    collect(&world, &["codex"]);
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    until_found(&world, &[("codex", shared.len() as u64)]).await;
    world
        .until_collected(
            &shared
                .iter()
                .map(|id| key("codex", id, None))
                .collect::<Vec<_>>(),
        )
        .await;
    assert_eq!(
        world
            .state()
            .stored
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>(),
        codex_keys(&shared)
    );

    run(&world, &["agent", "allow", "sessions", &private]).await;
    until_found(
        &world,
        &[("codex", (shared.len() + private_sessions.len()) as u64)],
    )
    .await;
}

#[tokio::test]
async fn other_tools_sessions_stay_here_once_a_command_runs_in_a_private_folder() {
    let mut world = World::with_a_dashboard_open().await;
    let [private, elsewhere] = folders(&world);
    let session = numbered(1);
    let kimi = format!(".kimi-code/sessions/wd/session_{session}");
    let antigravity = ".gemini/antigravity-cli";
    let only_commands_in = |log: &str, started: &str, folder: &str| -> String {
        log.lines()
            .map(|line| {
                let mut row: Value = serde_json::from_str(line).unwrap();

                if row[started]["cwd"].is_string() {
                    row[started]["cwd"] = json!(elsewhere);
                }
                format!("{}\n", row.to_string().replace("/orchard", folder))
            })
            .collect()
    };

    world.write(
        &format!("{kimi}/state.json"),
        json!({"id":session,"cwd":elsewhere}).to_string(),
        20,
    );
    world.write(
        &format!("{kimi}/agents/main/wire.jsonl"),
        only_commands_in(KIMI, "environmentDisclosure", &private),
        20,
    );

    let antigravity_session = |id: &str, metadata: &str, folder: &str| {
        world.write(
            &format!("{antigravity}/brain/{id}/.system_generated/logs/transcript_full.jsonl"),
            ANTIGRAVITY.replace("/orchard", folder),
            20,
        );
        let db = database(&world, &format!("{antigravity}/conversations/{id}.db"));

        db.execute_batch(
            "create table trajectory_metadata_blob(id text,data blob);
             create table parent_references(idx integer primary key,data blob);
             create table steps(idx integer primary key,metadata blob);
             create table gen_metadata(idx integer primary key,data blob,size integer);",
        )
        .unwrap();
        db.execute(
            "insert into trajectory_metadata_blob values('main',?1)",
            [metadata.as_bytes()],
        )
        .unwrap();
    };
    let in_work = field(1, &field(1, &format!("file://{elsewhere}")));

    antigravity_session(&session, &in_work, &private);
    antigravity_session(&numbered(2), &in_work, &elsewhere);
    antigravity_session(&numbered(3), &field(5, &numbered(2)), "../clients/acme");

    let deepseek = |id: &str, row: &Value| {
        world.write(
            &format!(".dsh/sessions/work/{id}/session.v4.jsonl"),
            format!(
                "{}{row}\n",
                DEEPSEEK
                    .replace("/orchard", &elsewhere)
                    .replace("0f8fad5b-d9cb-469f-a165-70867728950e", id)
            ),
            20,
        );
    };

    deepseek(
        &numbered(1),
        &json!({"type":"tool/call","time":1_797_760_822_000_u64,"seq":30,"data":{"callId":"prune",
            "name":"bash","arguments":json!({"command":"prune","workdir":"../clients/acme"}).to_string(),
            "turn":2}}),
    );
    deepseek(
        &numbered(2),
        &json!({"type":"tool/result","time":1_797_760_822_000_u64,"seq":30,"data":{"message":{
            "toolCallId":"prune","content":[]},"meta":{"cwd":private},"turn":2}}),
    );
    deepseek(
        &numbered(3),
        &json!({"type":"tool/call","time":1_797_760_822_000_u64,"seq":30,"data":{"callId":"prune",
            "name":"bash","arguments":json!({"command":format!("ls {private}")}).to_string(),
            "turn":2}}),
    );

    let grok_path =
        |id: &str| format!(".cursor/projects/work/agent-transcripts/agent-{id}/agent-{id}.jsonl");
    let in_index = numbered(4);

    world.write(
        &grok_path(GROK_SESSION),
        GROK.replace(
            r#""command":"pick --ripe""#,
            &format!(
                r#""command":"pick --ripe","working_directory":{}"#,
                json!(private)
            ),
        ),
        20,
    );
    world.write(&grok_path(&in_index), GROK, 20);
    let index = database(
        &world,
        ".cursor/projects/work/sdk-agent-store/local/index.db",
    );

    index.execute_batch(GROK_INDEX).unwrap();
    index
        .execute("update agents set workspace_ref=?1", [&elsewhere])
        .unwrap();
    index
        .execute_batch(&format!(
            "insert into agents select 'agent-{in_index}',name,workspace_ref,created_at,updated_at
               from agents;
             insert into runs(agent_id,run_id,turn_number) values('agent-{in_index}','run-3',1);
             insert into run_events values('run-3',1,json_object('message',json_object(
               'type','tool_call','call_id','call-9','name','shell',
               'args',json_object('command','prune','workingDirectory','{private}'))),null);"
        ))
        .unwrap();

    let opencode = database(&world, ".local/share/opencode/opencode.db");

    opencode
        .execute_batch(&OPENCODE.replace("/home/orchard/orchard-app", &elsewhere))
        .unwrap();
    opencode
        .execute(
            "update session_part set data=json_set(data,'$.state.input.workdir',?1)
              where call_id='call_2_0'",
            [&private],
        )
        .unwrap();

    let zcode = database(&world, ".zcode/cli/db/db.sqlite");

    zcode
        .execute_batch(&ZCODE.replace("/orchard", &elsewhere))
        .unwrap();
    zcode
        .execute(
            "update message set data=json_set(data,'$.path',json_object('cwd',?1)) where id='done'",
            [&private],
        )
        .unwrap();

    collect(
        &world,
        &[
            "kimi-code",
            "antigravity",
            "deepseek",
            "grok-build",
            "opencode",
            "zcode",
        ],
    );
    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.start();
    until_found(
        &world,
        &[
            ("kimi-code", 0),
            ("antigravity", 0),
            ("deepseek", 1),
            ("grok-build", 0),
            ("opencode", 0),
            ("zcode", 0),
        ],
    )
    .await;
    world
        .until_collected(&[key("deepseek", &numbered(3), None)])
        .await;
    assert_eq!(world.state().stored.len(), 1);

    run(&world, &["agent", "allow", "sessions", &private]).await;
    until_found(
        &world,
        &[
            ("kimi-code", 1),
            ("antigravity", 3),
            ("deepseek", 3),
            ("grok-build", 2),
            ("opencode", 3),
            ("zcode", 3),
        ],
    )
    .await;
}

#[tokio::test]
async fn a_session_an_earlier_agent_shared_is_checked_again_before_more_is_sent() {
    let mut world = World::with_a_dashboard_open().await;
    let [private, elsewhere] = folders(&world);
    let [shared_before, witness] = [1, 2].map(numbered);
    let path = codex_path(&shared_before);
    let state = world.path(if cfg!(target_os = "macos") {
        "Library/Application Support/FleetFrog-dev/session-folders.json"
    } else {
        ".local/state/fleetfrog-dev/session-folders.json"
    });

    world.write(
        &path,
        codex(
            &json!({"id":shared_before,"cwd":elsewhere}),
            &[command(&json!({"cmd":"prune","workdir":private}))],
        ),
        20,
    );
    collect(&world, &["codex"]);
    world.start();
    world
        .until_collected(&[key("codex", &shared_before, None)])
        .await;
    world.stop().await;

    run(&world, &["agent", "deny", "sessions", &private]).await;
    world.write(
        &codex_path(&witness),
        codex(&json!({"id":witness,"cwd":elsewhere}), &[]),
        20,
    );
    world.start();
    world.until_collected(&[key("codex", &witness, None)]).await;
    world.stop().await;

    let mut remembered: Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();

    remembered
        .as_object_mut()
        .unwrap()
        .remove("checked_commands")
        .unwrap();
    for file in remembered["files"].as_object_mut().unwrap().values_mut() {
        file.as_object_mut().unwrap().remove("commands").unwrap();
    }
    fs::write(&state, remembered.to_string()).unwrap();
    for (path, text) in [
        (&path, "Said after the update"),
        (&codex_path(&witness), "The other one goes on"),
    ] {
        fs::OpenOptions::new()
            .append(true)
            .open(world.path(path))
            .unwrap()
            .write_all(lines(&[said(text)]).as_bytes())
            .unwrap();
    }
    world.state().counts = Value::Null;
    world.start();
    until_found(&world, &[("codex", 1)]).await;
    world
        .until("the other session goes on", |state| {
            state.stored[&key("codex", &witness, None)]
                .text
                .contains("The other one goes on")
        })
        .await;
    assert!(
        !world
            .state()
            .received
            .iter()
            .any(|message| message.contains("Said after the update"))
    );
    assert!(
        world
            .state()
            .stored
            .contains_key(&key("codex", &shared_before, None))
    );
}
