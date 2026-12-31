mod support;

use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use support::{Answer, Stored, World, key};

const CODEX: &str = include_str!("fixtures/codex.jsonl");
const CLAUDE: &str = include_str!("fixtures/claude-code.jsonl");
const FIXTURE_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ONE: &str = "11111111-1111-4111-8111-111111111111";
const TWO: &str = "22222222-2222-4222-8222-222222222222";
const THREE: &str = "33333333-3333-4333-8333-333333333333";
const FOUR: &str = "44444444-4444-4444-8444-444444444444";

fn codex_name(id: &str) -> String {
    format!("rollout-2026-12-20T00-00-00-{id}.jsonl")
}

fn codex(id: &str) -> String {
    CODEX.replace(FIXTURE_ID, id)
}

fn claude(id: &str) -> String {
    CLAUDE.replace(FIXTURE_ID, id)
}

fn codex_message(text: &str) -> String {
    let content = json!([{"type":"input_text","text":text}]);
    format!(
        "{}\n",
        json!({"type":"response_item","payload":{"type":"message","role":"user","content":content}})
    )
}

fn claude_message(id: &str, text: &str) -> String {
    format!(
        "{}\n",
        json!({"type":"user","sessionId":id,"cwd":"/orchard","message":{"role":"user","content":text}})
    )
}

fn append(world: &World, path: &str, text: &str) {
    fs::OpenOptions::new()
        .append(true)
        .open(world.path(path))
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

fn bodies(events: &[Value]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|event| event["body"].as_str())
        .collect()
}

async fn saved_record(world: &World, session: &str) -> PathBuf {
    let record = world.path(if cfg!(target_os = "macos") {
        "Library/Application Support/FleetFrog-dev/collected-sessions.json"
    } else {
        ".local/state/fleetfrog-dev/collected-sessions.json"
    });
    tokio::time::timeout(std::time::Duration::from_secs(20), async {
        while !fs::read_to_string(&record).is_ok_and(|text| text.contains(session)) {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    record
}

#[tokio::test]
async fn finds_every_home_and_uploads_each_session_once_with_the_newest_first() {
    let mut world = World::new().await;
    let longer = codex(ONE) + &codex_message("Only in the longer copy");
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(longer.as_bytes()).unwrap();
    let frames = [codex(THREE), codex_message("From the second frame")]
        .map(|text| zstd::encode_all(text.as_bytes(), 0).unwrap())
        .concat();

    world.write(
        &format!(".codex/sessions/2026/12/{}", codex_name(ONE)),
        codex(ONE),
        40,
    );
    world.write(
        &format!(".codex-t3/archived_sessions/{}.gz", codex_name(ONE)),
        gzip.finish().unwrap(),
        50,
    );
    world.write(
        &format!(".codex-t3/sessions/{}", codex_name(TWO)),
        codex(TWO),
        10,
    );
    world.write(
        &format!(".codex_old/archived_sessions/{}.zst", codex_name(THREE)),
        frames,
        60,
    );
    world.write(".codex-notes/readme.md", "No sessions here", 0);
    world.write(".codex/sessions/2026/12/notes.jsonl", "{}\n", 0);
    symlink(world.path(".codex"), world.path(".codex-link")).unwrap();
    world.write(
        &format!(".claude/projects/fruit/{ONE}.jsonl"),
        claude(ONE),
        20,
    );
    world.write(
        &format!(".claude-work/projects/fruit/{ONE}/subagents/workflows/wf_1/agent-a1b2c3.jsonl"),
        claude(ONE).replace(
            r#""isSidechain":false"#,
            r#""isSidechain":true,"agentId":"a1b2c3""#,
        ),
        30,
    );
    world.start();

    let newest_first = [
        key("codex", TWO, None),
        key("claude-code", ONE, None),
        key("claude-code", ONE, Some("a1b2c3")),
        key("codex", ONE, None),
        key("codex", THREE, None),
    ];
    world.until_collected(&newest_first).await;
    world
        .until("the counts settle", |state| {
            state.counts
                == json!([
                    {"tool":"codex","found":3,"collected":3},
                    {"tool":"claude-code","found":2,"collected":2}
                ])
        })
        .await;

    let state = world.state();
    let order: Vec<String> = state
        .batches
        .iter()
        .map(|batch| {
            assert_eq!(batch["_tag"], "Start");
            key(
                batch["tool"].as_str().unwrap(),
                batch["session"].as_str().unwrap(),
                batch["subagent"].as_str(),
            )
        })
        .collect();
    assert_eq!(order, newest_first);
    assert!(
        state.stored[&newest_first[3]]
            .text
            .contains("Only in the longer copy")
    );
    assert!(
        state.stored[&newest_first[4]]
            .text
            .contains("From the second frame")
    );
    let subagent = &state.stored[&newest_first[2]];
    assert_eq!(
        subagent.origin,
        json!({"folder":"/orchard/api","repository":null,"parent":ONE,"forkedFrom":null})
    );
    assert!(subagent.text.contains("The mango is on row 42."));
    assert_eq!(state.stored[&newest_first[1]].origin["parent"], Value::Null);
}

#[tokio::test]
async fn sends_only_what_a_growing_file_gained_and_starts_again_when_its_past_changed() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    world.write(&path, codex(ONE), 5);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    let before = world.stored(&id);

    let unfinished = codex_message("Still being written");
    let (first_half, second_half) = unfinished.split_at(40);
    append(
        &world,
        &path,
        &(codex_message("A finished line") + first_half),
    );
    world.check_again();
    world
        .until("the finished line arrives", |state| {
            state.batches.len() == 2
        })
        .await;
    append(&world, &path, second_half);
    world
        .until("the last line arrives", |state| state.batches.len() == 3)
        .await;
    {
        let state = world.state();
        for (batch, expected) in state.batches[1..]
            .iter()
            .zip(["A finished line", "Still being written"])
        {
            assert_eq!(batch["_tag"], "Continue");
            assert_eq!(batch["pieces"].as_array().unwrap().len(), 1);
            assert!(batch["pieces"][0].as_str().unwrap().contains(expected));
        }
        assert_eq!(state.batches[1]["position"], before.position());
        assert!(state.stored[&id].is_complete());
    }

    let rewritten = fs::read_to_string(world.path(&path))
        .unwrap()
        .replace("failing revision", "changed revision");
    fs::write(
        world.path(&path),
        rewritten + &codex_message("After the rewrite"),
    )
    .unwrap();
    world.check_again();
    world
        .until("the session starts again", |state| state.batches.len() == 4)
        .await;
    let state = world.state();
    assert_eq!(state.batches[3]["_tag"], "Start");
    let text = &state.stored[&id].text;
    assert!(text.contains("changed revision") && !text.contains("failing revision"));
    assert!(text.contains("After the rewrite"));
}

#[tokio::test]
async fn a_new_schedule_does_not_check_sessions_or_plan_limits_again() {
    let mut world = World::new().await;
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE),
        1,
    );
    world.start();
    world.until_collected(&[key("codex", ONE, None)]).await;
    world
        .until("plan limits are reported", |state| {
            state.requests.iter().any(|tag| tag == "ReportLimits")
        })
        .await;
    let checks = |state: &support::State| {
        state
            .requests
            .iter()
            .filter(|tag| *tag == "HistoryPositions" || *tag == "ReportLimits")
            .count()
    };
    let statuses = |state: &support::State| {
        state
            .reports
            .iter()
            .filter(|report| report["_tag"] == "Status")
            .count()
    };
    let (checked, reported) = {
        let mut state = world.state();
        state.configuration["schedule"]["statusSeconds"] = json!(1);
        (checks(&state), statuses(&state))
    };

    world.configure();
    world
        .until("the new schedule applies", |state| {
            statuses(state) >= reported + 2
        })
        .await;

    assert_eq!(checks(&world.state()), checked);
}

#[tokio::test]
async fn a_growing_session_arrives_sooner_only_while_a_dashboard_is_visible() {
    let mut world = World::new().await;
    let log = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    let show_dashboard = |world: &World, visible: bool| {
        world.state().configuration["schedule"]["dashboardVisible"] = json!(visible);
        world.configure();
    };
    let has = |state: &support::State, text: &str| state.stored[&id].text.contains(text);

    world.write(&log, codex(ONE), 0);
    show_dashboard(&world, true);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    append(&world, &log, &codex_message("Water the mangoes"));
    let written = Instant::now();
    world
        .until("the message arrives", |state| {
            has(state, "Water the mangoes")
        })
        .await;
    assert!(written.elapsed() < Duration::from_secs(10));

    show_dashboard(&world, false);
    append(&world, &log, &codex_message("Pick the mangoes"));
    tokio::time::sleep(Duration::from_secs(17)).await;
    assert!(!has(&world.state(), "Pick the mangoes"));

    show_dashboard(&world, true);
    let opened = Instant::now();
    world
        .until("the next message arrives", |state| {
            has(state, "Pick the mangoes")
        })
        .await;
    assert!(opened.elapsed() < Duration::from_secs(5));

    world.stop().await;
}

#[tokio::test]
async fn an_agent_that_starts_with_collection_off_withdraws_its_plan_limits() {
    let mut world = World::new().await;
    world.collect(&[]);
    world.start();

    world
        .until("no plan limits are reported", |state| {
            state
                .limits
                .as_ref()
                .is_some_and(|limits| limits["homes"] == json!([]))
        })
        .await;
}

#[tokio::test]
async fn a_restart_trusts_its_record_only_where_the_hub_agrees() {
    let mut world = World::new().await;
    let kept = format!(".codex/sessions/{}", codex_name(ONE));
    let (kept_key, lost_key) = (key("codex", ONE, None), key("codex", TWO, None));
    world.write(&kept, codex(ONE), 5);
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        6,
    );
    world.start();
    world
        .until_collected(&[kept_key.clone(), lost_key.clone()])
        .await;
    let record = saved_record(&world, TWO).await;
    assert_eq!(
        fs::metadata(&record).unwrap().permissions().mode() & 0o777,
        0o600
    );
    world.stop().await;

    fs::set_permissions(world.path(&kept), fs::Permissions::from_mode(0o000)).unwrap();
    {
        let mut state = world.state();
        state.stored.remove(&lost_key);
        state.batches.clear();
        state.counts = Value::Null;
    }
    world.start();
    let all = json!([
        {"tool":"codex","found":2,"collected":2},
        {"tool":"claude-code","found":0,"collected":0}
    ]);
    world
        .until("only the readable log can be confirmed", |state| {
            state.counts[0] == json!({"tool":"codex","found":2,"collected":1})
                && state.stored.contains_key(&lost_key)
        })
        .await;
    {
        let state = world.state();
        assert_eq!(state.batches.len(), 1);
        assert_eq!(state.batches[0]["session"], TWO);
        assert_eq!(state.batches[0]["_tag"], "Start");
    }
    world.stop().await;

    fs::set_permissions(world.path(&kept), fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(&record, "{damaged").unwrap();
    {
        let mut state = world.state();
        state.batches.clear();
        state.counts = Value::Null;
    }
    world.start();
    world
        .until("the sessions are found again", |state| state.counts == all)
        .await;
    assert!(world.state().batches.is_empty());
}

#[tokio::test]
async fn an_updated_agent_replaces_only_the_sessions_its_filter_reads_differently() {
    const ORDINARY: &str = "This is a basic implementation of the parser";
    let mut world = World::new().await;
    let [changed, same, deleted] =
        [ONE, TWO, THREE].map(|id| format!(".codex/sessions/{}", codex_name(id)));
    let [changed_key, same_key, deleted_key] = [ONE, TWO, THREE].map(|id| key("codex", id, None));
    world.write(&changed, codex(ONE) + &codex_message(ORDINARY), 3);
    world.write(&same, codex(TWO), 2);
    world.write(&deleted, codex(THREE) + &codex_message(ORDINARY), 1);
    world.start();
    world
        .until_collected(&[changed_key.clone(), same_key.clone(), deleted_key.clone()])
        .await;
    let record = saved_record(&world, ONE).await;
    world.stop().await;

    let mut earlier: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    earlier["pairing"]["parser"] = json!(1);
    for (id, path) in [(&changed_key, &changed), (&deleted_key, &deleted)] {
        let collected = world.stored(id);
        let mut filtered = Stored {
            origin: collected.origin.clone(),
            target: collected.target,
            ..Stored::default()
        };
        for line in collected.text.replace(ORDINARY, "[redacted]").lines() {
            filtered.push(&format!("{line}\n"));
        }
        assert_ne!(filtered.position(), collected.position());
        earlier["files"][world.text_path(path)]["end"]["position"] = filtered.position();
        world.state().stored.insert(id.clone(), filtered);
    }
    for entry in earlier["files"].as_object_mut().unwrap().values_mut() {
        entry.as_object_mut().unwrap().remove("parser");
    }
    fs::write(&record, earlier.to_string()).unwrap();
    fs::remove_file(world.path(&deleted)).unwrap();
    world.state().batches.clear();
    let kept = world.stored(&deleted_key);

    world.start();
    world
        .until("the changed session is replaced", |state| {
            state.stored[&changed_key].text.contains(ORDINARY)
        })
        .await;

    assert!(world.stored(&changed_key).is_complete());
    assert_eq!(world.stored(&deleted_key).position(), kept.position());
    let state = world.state();
    assert_eq!(state.batches.len(), 1);
    assert_eq!(state.batches[0]["_tag"], "Start");
    assert_eq!(state.batches[0]["session"], ONE);
}

#[tokio::test]
async fn claude_sizes_reread_only_claude_activity_when_the_hub_upgrades() {
    let mut world = World::new().await;
    let path = format!(".claude/projects/orchard/{ONE}.jsonl");
    let id = key("claude-code", ONE, None);
    let other = key("codex", TWO, None);
    let text = "Base directory for this skill: /example/prune\n\nCut here. 🪴";
    let load = json!({"type":"user","sessionId":ONE,"isMeta":true,"sourceToolUseID":"load",
        "message":{"role":"user","content":text}});
    world.write(&path, claude(ONE) + &format!("{load}\n"), 60);
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        60,
    );
    world.state().event_version = Some(2);
    world.state().takes_activity = true;
    world.start();
    world
        .until("the older hub holds both recordings", |state| {
            [&id, &other]
                .iter()
                .all(|key| state.stored.get(*key).is_some_and(covers_everything))
        })
        .await;
    world.stop_as_a_service_does().await;
    let old = world.stored(&id).activity;
    assert_eq!(old.position["reader"], 3);
    assert!(old.rows.iter().all(|row| row["kind"] != "skill"));
    {
        let mut state = world.state();
        state.batches.clear();
        state.activity.clear();
        state.event_version = Some(3);
    }
    world.start();
    world
        .until("the unchanged log gains its measurements", |state| {
            state.stored[&id].activity.position["reader"] == 4
        })
        .await;
    world.stop_as_a_service_does().await;
    let measured = world.stored(&id).activity;
    let sizes = measured
        .rows
        .iter()
        .filter(|row| row["kind"] == "skill")
        .collect::<Vec<_>>();
    assert_eq!(sizes.len(), 1);
    assert_eq!(sizes[0]["characters"], text.chars().count());
    assert!(
        !json!(world.state().activity)
            .to_string()
            .contains("Cut here.")
    );
    assert_eq!(world.stored(&other).activity.position["reader"], 3);
    assert!(
        world
            .state()
            .activity
            .iter()
            .all(|request| request["tool"] == "claude-code")
    );
    assert!(world.state().batches.is_empty());

    world.state().event_version = Some(2);
    world.state().stored.get_mut(&id).unwrap().activity = Default::default();
    world.start();
    world
        .until("an older hub gets the original rows", |state| {
            covers_everything(&state.stored[&id])
        })
        .await;
    world.stop_as_a_service_does().await;
    assert_eq!(world.stored(&id).activity, old);
    world.state().event_version = Some(3);
    world.start();
    world
        .until("the reader restores the same activity", |state| {
            state.stored[&id].activity == measured
        })
        .await;
    assert!(world.state().batches.is_empty());
}

#[tokio::test]
async fn claude_sizes_resume_an_interrupted_reread_without_resending_the_transcript() {
    let mut world = World::new().await;
    let path = format!(".claude/projects/orchard/{ONE}.jsonl");
    let id = key("claude-code", ONE, None);
    let added = |uuid: &str, count| {
        let skills = vec![json!({"name":"prune","content":"Trim."}); count];
        let row = json!({"type":"attachment","uuid":uuid,"attachment":{
            "type":"invoked_skills","skills":skills
        }});
        format!("{row}\n")
    };
    let count = |stored: &Stored| {
        stored
            .activity
            .rows
            .iter()
            .filter(|row| row["kind"] == "skill")
            .count()
    };
    world.write(&path, claude(ONE) + &added("first", 2100), 60);
    world.state().event_version = Some(2);
    world.state().takes_activity = true;
    world.start();
    world
        .until("the transcript arrives", |state| {
            state.stored.get(&id).is_some_and(covers_everything)
        })
        .await;
    world.stop_as_a_service_does().await;
    {
        let mut state = world.state();
        state.batches.clear();
        state.activity.clear();
        state.event_version = Some(3);
        state.activity_answers.push_back(None);
        state
            .activity_answers
            .extend((0..20).map(|_| Some(Answer::Drop)));
    }
    world.start();
    world
        .until("the second activity batch is interrupted", |state| {
            state.activity.len() >= 2
        })
        .await;
    world.stop().await;
    let reached = world.stored(&id);
    assert_eq!(reached.activity.position["reader"], 4);
    assert!((1..2100).contains(&count(&reached)));
    world.state().activity_answers.clear();
    world.state().activity.clear();
    world.start();
    world
        .until("the remaining copies arrive", |state| {
            covers_everything(&state.stored[&id])
        })
        .await;
    world.stop_as_a_service_does().await;
    assert_eq!(world.state().activity[0]["from"], reached.activity.position);
    assert_eq!(count(&world.stored(&id)), 2100);

    let moved = format!(".claude/projects/garden/{ONE}.jsonl");
    fs::create_dir_all(world.path(".claude/projects/garden")).unwrap();
    fs::rename(world.path(&path), world.path(&moved)).unwrap();
    append(&world, &moved, &added("last", 1));
    world.start();
    world
        .until("a new attachment arrives after a move", |state| {
            count(&state.stored[&id]) == 2101
        })
        .await;
    assert!(world.state().batches.is_empty());
}

#[tokio::test]
async fn claude_sizes_in_a_subagent_include_the_notice_without_the_instructions() {
    let mut world = World::new().await;
    let note = "Skill /prune was loaded earlier. Use those instructions. 🪴";
    let instructions = "Base directory for this skill: /garden/prune\n\nTrim the branches.";
    let mut log = String::new();
    for (id, name, text) in [
        ("one", "Skill", instructions),
        ("two", "Skill", note),
        ("three", "Bash", "Other context."),
        ("four", "Skill", "Rejected call."),
    ] {
        let mut rows = [
            json!({"type":"assistant","message":{"role":"assistant","content":[
                {"type":"tool_use","id":id,"name":name,"input":{"skill":"prune"}}
            ]}}),
            json!({"type":"user","message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":id,"content":"Done."}
            ]}}),
            json!({"type":"user","isMeta":true,"sourceToolUseID":id,"message":{"role":"user","content":text}}),
        ];
        if id == "four" {
            rows[0]["message"]["role"] = json!("user");
        }
        for row in &mut rows {
            row["sessionId"] = json!(ONE);
            row["isSidechain"] = json!(true);
            row["agentId"] = json!("sprout");
            row["cwd"] = json!("/orchard");
            row["timestamp"] = json!("2026-12-20T10:00:00Z");
            log.push_str(&format!("{row}\n"));
        }
    }
    world.write(
        &format!(".claude/projects/tree/{ONE}/subagents/agent-sprout.jsonl"),
        log,
        1,
    );
    world.state().event_version = Some(3);
    world.state().takes_activity = true;
    world.start();
    let id = key("claude-code", ONE, Some("sprout"));
    world
        .until("the subagent's activity arrives", |state| {
            state.stored.get(&id).is_some_and(covers_everything)
        })
        .await;
    let stored = world.stored(&id);
    let rows = stored
        .activity
        .rows
        .iter()
        .filter(|row| row["kind"] == "skill")
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["characters"], instructions.chars().count());
    assert!(rows[0].get("notice").is_none());
    assert_eq!(rows[1]["characters"], note.chars().count());
    assert_eq!(rows[1]["notice"], true);
    for private in [
        note,
        "/garden/prune",
        "Trim the branches.",
        "Other context.",
    ] {
        assert!(!stored.text.contains(private));
        assert!(!json!(stored.activity.rows).to_string().contains(private));
    }
}

#[tokio::test]
async fn an_older_hub_gets_events_it_can_read_until_it_is_updated() {
    let mut world = World::new().await;
    let summary = json!({
        "type":"user","isCompactSummary":true,"sessionId":ONE,"cwd":"/orchard",
        "message":{"role":"user","content":"The pears are picked"}
    });
    let counts = json!({"input_tokens":4,"output_tokens":2});
    let record =
        json!({"type":"token_usage_record","payload":{"response_id":"resp_1","usage":counts}});
    let usage = json!({"type":"event_msg","payload":{
        "type":"token_count","info":{"last_token_usage":counts}
    }});
    let changed = [key("claude-code", ONE, None), key("codex", TWO, None)];
    let same = key("codex", THREE, None);
    world.write(
        &format!(".claude/projects/orchard/{ONE}.jsonl"),
        claude(ONE) + &format!("{summary}\n"),
        3,
    );
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO) + &format!("{record}\n{usage}\n"),
        2,
    );
    world.write(
        &format!(".codex/sessions/{}", codex_name(THREE)),
        codex(THREE),
        1,
    );
    world.start();
    world
        .until_collected(&[changed[0].clone(), changed[1].clone(), same.clone()])
        .await;

    let last = |world: &World| {
        changed
            .each_ref()
            .map(|id| world.stored(id).events().last().unwrap().clone())
    };
    let [compaction, usage] = last(&world);
    assert_eq!(compaction["kind"], "user");
    assert!(usage.get("responseId").is_none());

    saved_record(&world, THREE).await;
    world.stop().await;
    {
        let mut state = world.state();
        state.event_version = Some(2);
        state.batches.clear();
    }
    world.start();
    world
        .until("both changed sessions are replaced", |state| {
            state.batches.len() == 2 && changed.iter().all(|id| state.stored[id].is_complete())
        })
        .await;

    let [compaction, usage] = last(&world);
    assert_eq!(compaction["kind"], "compaction");
    assert_eq!(compaction["body"], "The pears are picked");
    assert_eq!(usage["responseId"], "resp_1");
}

#[tokio::test]
async fn turning_a_tool_off_stops_its_upload_and_leaves_the_other_tool_collecting() {
    let mut world = World::new().await;
    let large = claude(ONE) + &claude_message(ONE, &"mango ".repeat(700)).repeat(1200);
    world.write(&format!(".claude/projects/fruit/{ONE}.jsonl"), large, 1);
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        9,
    );
    world.start();
    world
        .until("the upload is under way", |state| state.batches.len() >= 2)
        .await;
    world.collect(&["codex"]);
    world.until_collected(&[key("codex", TWO, None)]).await;
    let id = key("claude-code", ONE, None);
    let partial = world.stored(&id);
    assert!(!partial.is_complete());
    world
        .until("only Codex is counted", |state| {
            state.counts == json!([{"tool":"codex","found":1,"collected":1}])
        })
        .await;

    world.collect(&["claude-code"]);
    world.until_collected(std::slice::from_ref(&id)).await;
    let state = world.state();
    let starts = state
        .batches
        .iter()
        .filter(|batch| batch["_tag"] == "Start" && batch["tool"] == "claude-code");
    assert_eq!(starts.count(), 1);
}

#[tokio::test]
async fn collects_nothing_while_the_policy_denies_it_or_cannot_be_read() {
    for policy in [
        r#"{"allowedTiers":["git"],"deniedTiers":["cleanup","update","sessions"]}"#,
        "damaged",
    ] {
        let mut world = World::new().await;
        fs::write(world.path("config/policy.json"), policy).unwrap();
        world.write(
            &format!(".codex/sessions/{}", codex_name(ONE)),
            codex(ONE),
            1,
        );
        let discoveries = |state: &support::State| {
            state
                .reports
                .iter()
                .filter(|report| report["_tag"] == "Discovery")
                .count()
        };
        world.start();
        world
            .until("discovery finishes", |state| discoveries(state) == 1)
            .await;
        world.send(json!({"_tag": "Refresh"}));
        world
            .until("another discovery finishes", |state| {
                discoveries(state) == 2
            })
            .await;
        world.check_again();
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(
            !world
                .state()
                .requests
                .iter()
                .any(|tag| tag.starts_with("History") || tag == "ReportSessions")
        );

        let allowed = world
            .command(&["agent", "allow", "sessions"])
            .status()
            .await
            .unwrap();
        assert!(allowed.success());
        world.check_again();
        world.until_collected(&[key("codex", ONE, None)]).await;
    }
}

#[tokio::test]
async fn keeps_trying_after_the_hub_is_unavailable_and_skips_what_it_holds() {
    let mut world = World::new().await;
    for (id, age) in [(ONE, 1), (TWO, 2), (THREE, 3)] {
        world.write(
            &format!(".codex/sessions/{}", codex_name(id)),
            codex(id),
            age,
        );
    }
    {
        let mut state = world.state();
        let unavailable = || Answer::Reply(json!({"_tag":"Unavailable"}));
        state.held.push(key("codex", THREE, None));
        state.positions_answers.push_back(unavailable());
        state.batch_answers.push_back(Some(unavailable()));
    }
    world.start();
    world
        .until("everything but the held session is collected", |state| {
            state.counts[0] == json!({"tool":"codex","found":3,"collected":2})
        })
        .await;
    let state = world.state();
    let sent: Vec<&Value> = state
        .batches
        .iter()
        .map(|batch| &batch["session"])
        .collect();
    assert_eq!(sent, [ONE, TWO, ONE]);
}

#[tokio::test]
async fn a_session_the_hub_refused_is_tried_again() {
    let mut world = World::new().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    world.write(&path, codex(ONE) + &codex_message("Abandoned"), 1);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    fs::write(world.path(&path), codex(ONE)).unwrap();
    world.check_again();
    world
        .until("the shorter copy is refused", |state| {
            state.batches.len() == 2
        })
        .await;

    let longer = codex(ONE) + &codex_message("Rewound") + &codex_message("Going again");
    fs::write(world.path(&path), longer).unwrap();
    world.check_again();
    world
        .until("the longer copy replaces it", |state| {
            state.stored[&id].text.contains("Going again")
        })
        .await;
    assert!(!world.stored(&id).text.contains("Abandoned"));
}

#[tokio::test]
async fn a_denied_tool_leaves_the_other_collecting_and_is_tried_again() {
    let mut world = World::with_a_dashboard_open().await;
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE),
        1,
    );
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        2,
    );
    world.write(
        &format!(".claude/projects/fruit/{THREE}.jsonl"),
        claude(THREE),
        3,
    );
    world
        .state()
        .batch_answers
        .push_back(Some(Answer::Reply(json!({"_tag":"Denied"}))));
    world.start();
    world
        .until("the other tool is collected", |state| {
            state.counts == json!([{"tool":"claude-code","found":1,"collected":1}])
        })
        .await;
    assert_eq!(world.state().batches.len(), 2);

    world
        .until_collected(&[key("codex", ONE, None), key("codex", TWO, None)])
        .await;
}

#[tokio::test]
async fn a_tool_denied_while_a_retry_waits_is_left_alone_until_the_next_check() {
    let mut world = World::new().await;
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE),
        1,
    );
    world
        .state()
        .batch_answers
        .push_back(Some(Answer::Reply(json!({"_tag":"Unavailable"}))));
    world.start();
    world
        .until("the hub fails", |state| state.batches.len() == 1)
        .await;
    {
        let mut state = world.state();
        state.requests.clear();
        state
            .positions_answers
            .extend((0..1000).map(|_| Answer::Reply(json!({"_tag":"Denied"}))));
    }
    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    let state = world.state();
    let lookups = state
        .requests
        .iter()
        .filter(|request| *request == "HistoryPositions");
    assert_eq!(lookups.count(), 1);
}

#[tokio::test]
async fn a_dropped_connection_resumes_from_the_last_accepted_batch() {
    let mut world = World::new().await;
    let result = "line 🎛".repeat(200_000);
    let text = codex(ONE).replace("failed Result_50%", &result);
    world.write(&format!(".codex/sessions/{}", codex_name(ONE)), text, 1);
    world
        .state()
        .batch_answers
        .extend([None, None, Some(Answer::Drop)]);
    world.start();
    let id = key("codex", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let state = world.state();
    assert_eq!(state.connections, 2);
    let starts = state
        .batches
        .iter()
        .filter(|batch| batch["_tag"] == "Start");
    assert_eq!(starts.count(), 1);
    assert_eq!(state.batches[3]["position"], state.batches[2]["position"]);
    assert!(state.stored[&id].text.contains(&result));
}

#[tokio::test]
async fn live_sessions_arrive_while_a_backlog_uploads_over_a_slow_connection() {
    let mut world = World::new().await;
    let backlog: String = (0..700)
        .map(|number| codex_message(&format!("{number} {}", "mango ".repeat(150))))
        .collect();
    let [backlog_key, refused_key, new_key] = [ONE, TWO, THREE].map(|id| key("codex", id, None));
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE) + &backlog,
        60,
    );
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        0,
    );
    {
        let mut state = world.state();
        state.bytes_per_second = Some(16 * 1024);
        state
            .batch_answers
            .push_back(Some(Answer::Reply(json!({"_tag":"Unavailable"}))));
    }
    world.start();
    world
        .until("the backlog starts", |state| {
            state.stored.contains_key(&backlog_key)
        })
        .await;
    world.write(
        &format!(".codex/sessions/{}", codex_name(THREE)),
        codex(THREE),
        0,
    );
    world.until_collected(&[refused_key, new_key]).await;
    {
        let mut state = world.state();
        assert!(!state.stored[&backlog_key].is_complete());
        for batch in &state.batches {
            assert!(batch.to_string().len() < 50 * 1024);
        }
        state.bytes_per_second = None;
    }

    world.until_collected(&[backlog_key]).await;
    let state = world.state();
    let starts = state
        .batches
        .iter()
        .filter(|batch| batch["_tag"] == "Start" && batch["session"] == ONE);
    assert_eq!(starts.count(), 1);
    assert_eq!(state.connections, 1);
}

fn worked(calls: std::ops::Range<usize>) -> String {
    calls
        .flat_map(|number| {
            let call = format!("call-{number}");
            let at = "2026-12-20T10:00:00.000Z";
            [
                json!({"type":"function_call","call_id":call,"name":"exec_command","arguments":"{}"}),
                json!({"type":"function_call_output","call_id":call,"output":"done"}),
            ]
            .map(|payload| {
                let row = json!({"type":"response_item","timestamp":at,"payload":payload});
                format!("{row}\n")
            })
        })
        .collect()
}

fn changed_many_files(changes: std::ops::Range<usize>) -> String {
    let files: serde_json::Map<String, Value> = (0..50)
        .map(|file| {
            let path = format!("/orchard/{}/{file}", "mango".repeat(40));
            (path, json!({"type":"add","content":"ripe\n"}))
        })
        .collect();

    changes
        .map(|number| {
            let item =
                json!({"type":"FileChange","id":format!("call-{number}"),"changes":files.clone()});
            let payload = json!({"type":"item_completed","turn_id":"turn-1","item":item});
            format!("{}\n", json!({"type":"event_msg","payload":payload}))
        })
        .collect()
}

fn called(stored: &Stored) -> Vec<String> {
    stored
        .activity
        .rows
        .iter()
        .map(|row| row["key"].as_str().unwrap().to_owned())
        .filter(|key| key.starts_with("call-"))
        .collect()
}

fn call_names(calls: std::ops::Range<usize>) -> Vec<String> {
    calls.map(|number| format!("call-{number}")).collect()
}

fn covers_everything(stored: &Stored) -> bool {
    stored.is_complete() && stored.activity.position["events"] == stored.target
}

#[tokio::test]
async fn activity_reaches_a_hub_that_gained_it_without_sending_the_sessions_again() {
    let mut world = World::new().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    world.write(&path, codex(ONE) + &worked(0..3), 5);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    let record = saved_record(&world, ONE).await;
    world.stop().await;
    assert!(world.state().activity.is_empty());

    let mut saved: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    for file in saved["files"].as_object_mut().unwrap().values_mut() {
        file["end"].as_object_mut().unwrap().remove("activity");
    }
    fs::write(&record, saved.to_string()).unwrap();
    let batches = {
        let mut state = world.state();
        state.takes_activity = true;
        state.batches.len()
    };
    world.start();
    world
        .until("the activity arrives", |state| {
            covers_everything(&state.stored[&id])
        })
        .await;
    assert_eq!(called(&world.stored(&id)), call_names(0..3));
    assert_eq!(world.state().batches.len(), batches);

    let before = world.stored(&id).activity.position;
    append(&world, &path, &worked(3..4));
    world.check_again();
    world
        .until("the new activity arrives", |state| {
            state.stored[&id].activity.position != before && covers_everything(&state.stored[&id])
        })
        .await;
    assert_eq!(called(&world.stored(&id)), call_names(0..4));
    assert_eq!(world.state().activity.last().unwrap()["from"], before);
}

#[tokio::test]
async fn activity_an_older_reader_recorded_is_read_again_from_an_unchanged_log() {
    let mut world = World::new().await;
    let id = key("codex", ONE, None);
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE) + &worked(0..3),
        60,
    );
    world.state().takes_activity = true;
    world.start();
    world
        .until("the activity arrives", |state| {
            state.stored.get(&id).is_some_and(covers_everything)
        })
        .await;
    world.stop().await;

    let record = saved_record(&world, ONE).await;
    let mut saved: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    for file in saved["files"].as_object_mut().unwrap().values_mut() {
        file["end"]["activity"]["position"]["reader"] = json!(0);
    }
    fs::write(&record, saved.to_string()).unwrap();
    let batches = {
        let mut state = world.state();
        let stored = state.stored.get_mut(&id).unwrap();
        stored.activity.position["reader"] = json!(0);
        state.batches.len()
    };

    world.start();
    world
        .until("the activity is sent again", |state| {
            state.stored[&id].activity.position["reader"] != 0
        })
        .await;
    assert_eq!(called(&world.stored(&id)), call_names(0..3));
    assert_eq!(world.state().batches.len(), batches);
}

#[tokio::test]
async fn activity_carries_on_where_the_hub_has_it_after_the_agent_is_killed() {
    let mut world = World::new().await;
    let id = key("codex", ONE, None);
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE) + &changed_many_files(0..60),
        60,
    );
    {
        let mut state = world.state();
        state.takes_activity = true;
        state.activity_answers = [None, None].into();
        state
            .activity_answers
            .extend((0..20).map(|_| Some(Answer::Drop)));
    }
    world.start();
    world
        .until("the connection drops", |state| state.activity.len() >= 3)
        .await;
    world.stop().await;
    let reached = world.stored(&id).activity.position;
    let sent = world.state().activity.len();
    world.state().activity_answers.clear();
    assert_ne!(reached["rows"], 0);
    assert!(!covers_everything(&world.stored(&id)));

    world.start();
    world
        .until("the rest arrives", |state| {
            covers_everything(&state.stored[&id])
        })
        .await;
    assert_eq!(called(&world.stored(&id)), call_names(0..60));
    assert_eq!(world.state().activity[sent]["from"], reached);
}

#[tokio::test]
async fn live_sessions_arrive_while_activity_uploads_over_a_slow_connection() {
    let mut world = World::new().await;
    let [old, new] = [ONE, TWO].map(|id| key("codex", id, None));
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE) + &changed_many_files(0..150),
        60,
    );
    world.state().takes_activity = true;
    world.start();
    world
        .until("the old session's activity starts", |state| {
            !state.activity.is_empty()
        })
        .await;
    world.state().bytes_per_second = Some(64 * 1024);
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        0,
    );
    world
        .until("the new session arrives", |state| {
            state.stored.get(&new).is_some_and(Stored::is_complete)
        })
        .await;
    assert!(!covers_everything(&world.stored(&old)));

    world.state().bytes_per_second = None;
    world
        .until("all activity arrives", |state| {
            [&old, &new]
                .iter()
                .all(|id| covers_everything(&state.stored[*id]))
        })
        .await;
    assert_eq!(called(&world.stored(&old)), call_names(0..150));
    assert_eq!(world.state().connections, 1);
}

#[tokio::test]
async fn activity_the_hub_refuses_does_not_hold_up_the_session() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    world.write(&path, codex(ONE), 5);
    {
        let mut state = world.state();
        state.takes_activity = true;
        state
            .activity_answers
            .push_back(Some(Answer::Reply(json!({"_tag":"Held"}))));
    }
    world.start();
    world
        .until("the activity is refused", |state| {
            !state.activity.is_empty()
        })
        .await;
    append(&world, &path, &codex_message("Still collected"));
    world
        .until("the session grows", |state| {
            state.stored[&id].text.contains("Still collected")
        })
        .await;
    assert_eq!(world.state().activity.len(), 1);
}

#[tokio::test]
async fn a_hub_that_reads_compressed_messages_gets_the_same_session_in_far_fewer_bytes() {
    let mut world = World::new().await;
    let id = key("codex", ONE, None);
    let messages: String = (0..6000)
        .map(|number| codex_message(&format!("{number} {}", "mango ".repeat(number % 40))))
        .collect();
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE) + &messages + &changed_many_files(0..60),
        60,
    );
    world.state().takes_activity = true;
    world.start();
    world
        .until("the session and its activity arrive", |state| {
            state.stored.get(&id).is_some_and(covers_everything)
        })
        .await;
    let plain = std::mem::take(&mut *world.state());
    world.stop().await;
    world.collect(&["codex"]);
    {
        let mut state = world.state();
        state.takes_activity = true;
        state.configuration["decompressedMessageLimit"] = json!(2 * 1024 * 1024);
    }
    world.start();
    world
        .until("the session and its activity arrive again", |state| {
            state.stored.get(&id).is_some_and(covers_everything)
        })
        .await;

    let compressed = world.state();
    assert_eq!(compressed.stored[&id].activity, plain.stored[&id].activity);
    assert_eq!(compressed.stored[&id].text, plain.stored[&id].text);
    assert!(compressed.bytes_received * 4 < plain.bytes_received);
    assert!(compressed.batches.len() * 4 < plain.batches.len());
}

#[tokio::test]
async fn a_session_that_no_longer_reads_as_its_record_says_is_read_again() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    world.write(&path, codex(ONE), 60);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    let record = saved_record(&world, ONE).await;
    world.stop().await;

    let mut earlier: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    earlier["files"][world.text_path(&path)]["end"]["position"]["chain"] = json!("another reading");
    fs::write(&record, earlier.to_string()).unwrap();
    world.state().stored.clear();

    world.start();
    world.until_collected(&[id]).await;
}

#[tokio::test]
async fn a_file_that_becomes_readable_is_collected() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    world.write(&path, codex(ONE), 1);
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        2,
    );
    let path = world.path(&path);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    world.until_collected(&[key("codex", TWO, None)]).await;

    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    world.until_collected(&[key("codex", ONE, None)]).await;
}

#[tokio::test]
async fn detects_same_size_rewrites_and_replacements_with_the_original_modification_time() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".claude/projects/orchard/{ONE}.jsonl");
    let id = key("claude-code", ONE, None);
    world.write(&path, claude_message(ONE, "first"), 60);
    let log = world.path(&path);
    let modified = fs::metadata(&log).unwrap().modified().unwrap();
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    for (message, target) in [("other", log.clone()), ("third", world.path("replacement"))] {
        fs::write(&target, claude_message(ONE, message)).unwrap();
        fs::File::options()
            .append(true)
            .open(&target)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        if target != log {
            fs::rename(target, &log).unwrap();
        }
        world.check_again();
        world
            .until("the edited message arrives", |state| {
                state.stored[&id].text.contains(message)
            })
            .await;
        assert_eq!(bodies(&world.stored(&id).events()), ["/orchard", message]);
    }
}

#[tokio::test]
async fn an_edit_far_from_the_end_is_found_once_the_session_goes_quiet() {
    let mut world = World::with_a_dashboard_open().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    let text = codex(ONE) + &codex_message(&"mango ".repeat(20_000));
    world.write(&path, &text, 5);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    let edited = text.replace("failing revision", "altered revision");
    assert_eq!(edited.len(), text.len());
    fs::write(world.path(&path), edited + &codex_message("One more line")).unwrap();
    fs::File::options()
        .append(true)
        .open(world.path(&path))
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(10 * 60 - 5))
        .unwrap();
    world.check_again();
    world
        .until("the new line arrives", |state| {
            state.stored[&id].text.contains("One more line")
        })
        .await;
    world
        .until("the edit arrives", |state| {
            state.stored[&id].text.contains("altered revision") && state.stored[&id].is_complete()
        })
        .await;
    assert!(!world.stored(&id).text.contains("failing revision"));
}

#[tokio::test]
async fn a_session_rewritten_halfway_through_its_upload_starts_again() {
    let mut world = World::new().await;
    let path = format!(".codex/sessions/{}", codex_name(ONE));
    let id = key("codex", ONE, None);
    let text = codex(ONE) + &codex_message(&"mango ".repeat(3000)).repeat(20);
    world.write(&path, &text, 1);
    world.state().batch_answers.extend([
        None,
        None,
        Some(Answer::Reply(json!({"_tag":"Unavailable"}))),
    ]);
    world.start();
    world
        .until("half the session is stored", |state| {
            state.batches.len() == 3
        })
        .await;
    fs::write(
        world.path(&path),
        text.replace("failing revision", "altered revision"),
    )
    .unwrap();

    world.until_collected(std::slice::from_ref(&id)).await;
    let stored = world.stored(&id).text;
    assert!(stored.contains("altered revision") && !stored.contains("failing revision"));
}

#[tokio::test]
async fn a_line_it_cannot_read_leaves_a_gap_and_keeps_the_rest() {
    let mut world = World::new().await;
    let broken = "{\"type\":\"response_item\",\"payload\n";
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        format!(
            "{broken}{}{broken}[1]\n{}",
            codex(ONE),
            codex_message("After the damage")
        ),
        1,
    );
    world.write(
        &format!(".claude/projects/fruit/{TWO}.jsonl"),
        format!(
            "{broken}{}{broken}{}",
            claude(TWO),
            claude_message(TWO, "After the damage")
        ),
        2,
    );
    world.start();
    let keys = [key("codex", ONE, None), key("claude-code", TWO, None)];
    world.until_collected(&keys).await;
    for key in &keys {
        let events = world.stored(key).events();
        let (last, earlier) = events.split_last().unwrap();
        assert_eq!(last["body"], "After the damage");
        assert_eq!(earlier.last().unwrap()["kind"], "gap");
        assert!(earlier.len() > 8);
    }
}

#[tokio::test]
async fn names_the_repository_only_when_the_evidence_is_certain() {
    let mut world = World::new().await;
    let remote =
        |name: &str| json!({"_tag":"Remote","host":"example.test","path":format!("fruit/{name}")});
    let url = |name: &str| format!("https://example.test/fruit/{name}.git");
    world.repository("Projects/mango", Some(&url("mango")));
    world.repository("Projects/lime", Some(&url("lime")));
    world.repository("Projects/local", None);
    let worktree = world.text_path(".t3/worktrees/renamed/present");
    fs::create_dir_all(world.path(".t3/worktrees/renamed")).unwrap();
    world.git("Projects/mango", &["worktree", "add", "-q", &worktree]);
    let neighbour = world.text_path("branches/neighbour");
    world.git("Projects/mango", &["worktree", "add", "-q", &neighbour]);
    fs::create_dir_all(world.path("Projects/mango/docs")).unwrap();
    fs::create_dir_all(world.path("plain")).unwrap();
    let root = std::process::Command::new("git")
        .args([
            "-C",
            &world.text_path("Projects/local"),
            "rev-parse",
            "HEAD",
        ])
        .output()
        .unwrap();
    let root = String::from_utf8(root.stdout).unwrap();

    let cases = [
        ("Projects/mango/docs", remote("mango")),
        (
            "Projects/local",
            json!({"_tag":"RootCommit","sha":root.trim()}),
        ),
        ("Projects/mango/deleted/deeper", remote("mango")),
        ("branches/neighbour", remote("mango")),
        (".t3/worktrees/renamed/deleted", remote("mango")),
        (".t3/worktrees/renamed/deleted/src", remote("mango")),
        (".t3/worktrees/lime/deleted", remote("lime")),
        (".codex/worktrees/4f2a/lime", remote("lime")),
        (".t3/worktrees/unknown/deleted", Value::Null),
        ("elsewhere/lime", Value::Null),
        ("elsewhere/lime/deleted", Value::Null),
        ("branches/deleted", Value::Null),
        ("plain", Value::Null),
    ];
    let ids: Vec<String> = (0..cases.len())
        .map(|index| format!("{index:08x}-1111-4111-8111-111111111111"))
        .collect();
    for ((folder, _), id) in cases.iter().zip(&ids) {
        let transcript = claude(id).replace("/orchard/api", &world.text_path(folder));
        world.write(&format!(".claude/projects/fruit/{id}.jsonl"), transcript, 1);
    }
    world.start();
    let keys: Vec<String> = ids.iter().map(|id| key("claude-code", id, None)).collect();
    world.until_collected(&keys).await;
    for ((folder, repository), key) in cases.iter().zip(&keys) {
        let origin = world.stored(key).origin;
        assert_eq!(origin["folder"], world.text_path(folder));
        assert_eq!(origin["repository"], *repository, "{folder}");
    }
}

#[tokio::test]
async fn a_folder_outside_any_repository_does_not_wait_for_git() {
    let mut world = World::new().await;
    world.git_never_answers_in_documents();
    fs::create_dir_all(world.path("Documents/Codex/apricot")).unwrap();
    world.write(
        &format!(".claude/projects/fruit/{ONE}.jsonl"),
        claude(ONE).replace("/orchard/api", &world.text_path("Documents/Codex/apricot")),
        1,
    );
    world.start();
    let session = key("claude-code", ONE, None);
    world.until_collected(std::slice::from_ref(&session)).await;
    assert_eq!(world.stored(&session).origin["repository"], Value::Null);
}

#[tokio::test]
async fn a_later_session_reports_the_remote_its_folder_has_gained() {
    let mut world = World::new().await;
    world.repository("Projects/guava", None);
    let transcript =
        |id: &str| claude(id).replace("/orchard/api", &world.text_path("Projects/guava"));
    world.write(
        &format!(".claude/projects/fruit/{ONE}.jsonl"),
        transcript(ONE),
        5,
    );
    let second = transcript(TWO);
    world.start();
    let (before, after) = (key("claude-code", ONE, None), key("claude-code", TWO, None));
    world.until_collected(std::slice::from_ref(&before)).await;
    assert_eq!(
        world.stored(&before).origin["repository"]["_tag"],
        "RootCommit"
    );

    world.git(
        "Projects/guava",
        &[
            "remote",
            "add",
            "origin",
            "https://example.test/fruit/guava.git",
        ],
    );
    world.write(&format!(".claude/projects/fruit/{TWO}.jsonl"), second, 1);
    world.check_again();
    world.until_collected(std::slice::from_ref(&after)).await;
    assert_eq!(
        world.stored(&after).origin["repository"],
        json!({"_tag":"Remote","host":"example.test","path":"fruit/guava"})
    );
}

#[tokio::test]
async fn links_children_and_forks_to_the_sessions_they_came_from() {
    let mut world = World::new().await;
    let meta = |id: &str, extra: Value| {
        let mut payload = json!({"id":id,"cwd":"/orchard/api"});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        format!("{}\n", json!({"type":"session_meta","payload":payload}))
    };
    let child = meta(
        TWO,
        json!({
            "forked_from_id":ONE,
            "parent_thread_id":ONE,
            "git":{"repository_url":"https://user:synthetic_marker_1@example.test/Fruit/Mango.git"}
        }),
    );
    let spawned = json!({"source":{"subagent":{"thread_spawn":{"parent_thread_id":ONE}}}});
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        child + &meta(ONE, json!({})) + &codex_message("Inherited"),
        1,
    );
    world.write(
        &format!(".codex/sessions/{}", codex_name(THREE)),
        meta(THREE, spawned) + &codex_message("Spawned"),
        2,
    );
    let copied = claude(FOUR).replace(
        r#""isSidechain":false"#,
        &format!(
            r#""isSidechain":false,"forkedFrom":{{"sessionId":"{ONE}","messageUuid":"{TWO}"}}"#
        ),
    );
    let own = claude(FOUR).replace("msg_1", "msg_9");
    world.write(
        &format!(".claude/projects/fruit/{FOUR}.jsonl"),
        copied + &own,
        3,
    );
    world.start();

    let keys = [
        key("codex", TWO, None),
        key("codex", THREE, None),
        key("claude-code", FOUR, None),
    ];
    world.until_collected(&keys).await;
    let [forked, spawned, claude_fork] = keys.map(|key| world.stored(&key));
    assert_eq!(
        forked.origin,
        json!({
            "folder":"/orchard/api",
            "repository":{"_tag":"Remote","host":"example.test","path":"fruit/mango"},
            "parent":ONE,
            "forkedFrom":ONE
        })
    );
    assert!(bodies(&forked.events()).contains(&"Inherited"));
    assert_eq!(spawned.origin["parent"], ONE);
    assert_eq!(spawned.origin["forkedFrom"], Value::Null);
    assert_eq!(claude_fork.origin["forkedFrom"], ONE);
    assert_eq!(claude_fork.origin["parent"], Value::Null);
    let events = claude_fork.events();
    let messages = bodies(&events)
        .into_iter()
        .filter(|body| *body == "The mango is on row 42.");
    assert_eq!(messages.count(), 2);
    let usage: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "usage")
        .collect();
    assert_eq!(usage.len(), 4);
    assert!(
        usage
            .iter()
            .all(|event| event["claude"]["message"] == "msg_9")
    );
}

#[tokio::test]
async fn filters_secrets_and_private_content_and_keeps_calls_and_usage() {
    let mut world = World::new().await;
    let call = json!({
        "type":"assistant","sessionId":ONE,"cwd":"/orchard/api","requestId":"req_1",
        "message":{"role":"assistant","id":"msg_1","content":[
            {"type":"tool_use","name":"Read","id":"image_call","input":{"file_path":"fruit.png"}}
        ],"usage":{
            "input_tokens":3,"cache_creation_input_tokens":7,"output_tokens":9,"speed":"fast",
            "cache_creation":{"ephemeral_1h_input_tokens":5,"ephemeral_5m_input_tokens":2}
        }}
    });
    let mut invalid = call.clone();
    invalid["message"]["content"] = json!("Malformed counter");
    invalid["message"]["usage"] = json!({
        "input_tokens":8,"cache_creation_input_tokens":-1,"output_tokens":11,"speed":null
    });
    let image = json!({
        "type":"user","sessionId":ONE,"cwd":"/orchard/api",
        "message":{"role":"user","content":[{
            "type":"tool_result","tool_use_id":"image_call",
            "content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"b21pdCBzY3JlZW5zaG90"}}]
        }]}
    });
    let side = |text: &str, agent: Value| {
        json!({
            "type":"assistant","sessionId":ONE,"cwd":"/orchard/api","isSidechain":true,"agentId":agent,
            "message":{"role":"assistant","content":text,"usage":{"input_tokens":1,"output_tokens":1}}
        })
    };
    let rows = [
        call,
        image,
        invalid,
        side("Sidechain with its own file", json!("a1b2c3")),
        side("Sidechain only here", Value::Null),
    ]
    .map(|row| format!("{row}\n"))
    .concat();
    world.write(
        &format!(".claude/projects/fruit/{ONE}.jsonl"),
        claude(ONE) + &rows,
        1,
    );
    let cache_write = CODEX
        .replace(FIXTURE_ID, TWO)
        .replace(
            r#""total_token_usage":{"#,
            r#""total_token_usage":{"cache_write_input_tokens":6,"#,
        )
        .replace(r#"{\"cmd\":\"test --revision=1\"}"#, "{invalid");
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        cache_write,
        2,
    );
    world.start();
    let keys = [key("claude-code", ONE, None), key("codex", TWO, None)];
    world.until_collected(&keys).await;
    let [claude, codex] = keys.map(|key| world.stored(&key));

    for text in [&claude.text, &codex.text] {
        assert!(!text.contains("synthetic_marker") && !text.contains("omit "));
        assert!(!text.contains("b21pdCBzY3JlZW5zaG90"));
    }
    let events = claude.events();
    let linked = |id: &str| -> Vec<&Value> {
        events
            .iter()
            .filter(|event| event["call"] == id)
            .map(|event| &event["kind"])
            .collect()
    };
    assert_eq!(linked("tool_a"), ["call", "result"]);
    assert_eq!(linked("image_call"), ["call", "result"]);
    assert!(bodies(&events).contains(&"[omitted]"));
    assert!(bodies(&events).contains(&"Sidechain only here"));
    assert!(!bodies(&events).contains(&"Sidechain with its own file"));
    let usage: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "usage")
        .collect();
    assert_eq!(usage.len(), 7);
    assert_eq!(
        usage[0]["claude"],
        json!({"message":"msg_1","uncached":10,"cached":6,"cacheWrite":2,"output":1,"reasoning":null})
    );
    assert!(usage[0].get("speed").is_none());
    assert_eq!(
        usage[1]["claude"],
        json!({"message":"msg_1","advisor":1,"uncached":3,"cached":0,"cacheWrite":null,"output":2,"reasoning":0})
    );
    assert_eq!(usage[1]["model"], "heron");
    assert_eq!(
        usage[4]["claude"],
        json!({
            "message":"msg_1","uncached":3,"cached":null,"cacheWrite":7,"cacheWriteHour":5,
            "output":9,"reasoning":null
        })
    );
    assert_eq!(usage[4]["speed"], "fast");
    assert_eq!(
        usage[5]["claude"],
        json!({
            "message":"msg_1","uncached":null,"cached":null,"cacheWrite":null,"output":null,"reasoning":null
        })
    );
    assert_eq!(usage[5].get("speed"), Some(&Value::Null));

    let events = codex.events();
    assert_eq!(events[3]["body"], "{invalid");
    assert_eq!(events[3]["call"], "call_one");
    assert_eq!(events[4]["call"], "call_one");
    assert_eq!(
        events[4]["body"],
        "failed Result_50%/end.ts\nAuthorization: Bearer [redacted]\nhttps://user:[redacted]@example.test/log"
    );
    assert_eq!(events[6]["kind"], "gap");
    assert_eq!(events[7]["body"], "Fixed by switching to revision two.");
    assert_eq!(
        events[8]["total"],
        json!({"input":80,"output":40,"cached":20,"reasoning":10,"cacheWrite":6})
    );
    assert!(events[8]["last"].get("cacheWrite").is_none());
}

#[tokio::test]
async fn deepseek_uploads_only_the_childs_own_work_across_compressed_frames() {
    let mut world = World::new().await;
    world.collect(&["deepseek"]);
    let folder = format!(".dsh/sessions/--orchard--/{ONE}");
    let header = json!({"type":"session","version":4,"id":ONE,"parentSession":TWO,"origin":"subagent","isSeeded":true,"cwd":"/orchard"});
    let seed = format!(
        "{header}\n{}\n{}\n",
        json!({"type":"assistant/message","seq":0,"data":{"message":{"id":"old"},"usage":{"inputTokens":3,"outputTokens":5}}}),
        json!({"type":"session/end-seed","seq":1,"data":{"inherited":true}})
    );
    let added = format!(
        "{}\n",
        json!({"type":"user/message","seq":2,"data":{"source":{"kind":"user"},"content":[{"type":"text","text":"Count pears"}]}})
    );
    let frames = [&seed, &added]
        .map(|text| zstd::encode_all(text.as_bytes(), 0).unwrap())
        .concat();
    world.write(&format!("{folder}/session.v4.jsonl.zstd"), frames, 10);
    let parent = format!(".dsh/sessions/--orchard--/{TWO}/session.v4.jsonl");
    world.write(
        &parent,
        format!(
            "{}\n",
            json!({"type":"session","version":4,"id":TWO,"isSeeded":false})
        ),
        30,
    );
    world.start();
    let id = key("deepseek", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let stored = world.stored(&id);
    assert_eq!(stored.origin["parent"], TWO);
    let events = stored.events();
    assert_eq!(events.len(), 2);
    assert_eq!(bodies(&events), ["/orchard", "Count pears"]);
    world
        .until("only the child has content", |state| {
            state.counts == json!([{"tool":"deepseek","found":1,"collected":1}])
        })
        .await;

    let parent_id = key("deepseek", TWO, None);
    assert!(!world.state().stored.contains_key(&parent_id));
    append(&world, &parent, &added);
    world.check_again();
    world
        .until_collected(std::slice::from_ref(&parent_id))
        .await;
    assert_eq!(world.stored(&parent_id).events()[1]["body"], "Count pears");
}

#[tokio::test]
async fn deepseek_filters_the_whole_reply_and_keeps_only_original_tool_results() {
    let mut world = World::new().await;
    world.collect(&["deepseek"]);
    let lines = [
        json!({"type":"session","version":4,"id":ONE}),
        json!({"type":"user/message","data":{"source":{"kind":"runtime-context"},"content":"Setup"}}),
        json!({"type":"user/message","data":{"source":{"kind":"user"},"content":"Read the file"}}),
        json!({"type":"assistant/message","data":{"message":{"id":"a","content":[
            {"type":"text","text":"password:"},{"type":"text","text":"invented-marker-1"}
        ]}}}),
        json!({"type":"assistant/message","data":{"message":{"id":"b","content":[
            {"type":"text","text":"Authorization: Bearer "},{"type":"text","text":"invented-marker-1"}
        ]}}}),
        json!({"type":"tool/call","data":{"name":"read","callId":"call_ab|fc_cd","arguments":"fruit.txt"}}),
        json!({"type":"tool/result","data":{"message":{"toolCallId":"call_ab|fc_cd","content":[
            {"type":"text","text":"First\nAuthorization: Bearer "},{"type":"text","text":"invented-marker-1"}
        ]}}}),
        json!({"type":"tool/result","surfaceOp":{"op":"replace","startSeq":3,"endSeq":3},"data":{"message":{"toolCallId":"call_ab|fc_cd","content":"Shorter"}}}),
    ];
    world.write(
        &format!(".dsh/sessions/orchard/{ONE}/session.v4.jsonl"),
        lines.map(|row| format!("{row}\n")).concat(),
        10,
    );
    world.start();
    let id = key("deepseek", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let stored = world.stored(&id);
    let events = stored.events();
    assert_eq!(
        bodies(&events),
        [
            "",
            "Read the file",
            "password:[redacted]",
            "Authorization: Bearer [redacted]",
            "fruit.txt",
            "First\nAuthorization: Bearer [redacted]"
        ]
    );
    let call = events.iter().find(|event| event["kind"] == "call").unwrap();
    let result = events
        .iter()
        .find(|event| event["kind"] == "result")
        .unwrap();
    let id = call["call"].as_str().unwrap();
    assert!(!id.contains('|'));
    assert_eq!(result["call"], id);
}

#[tokio::test]
async fn deepseek_distinguishes_headless_ids_and_links_an_sdk_fork_without_replaying_its_seed() {
    let mut world = World::new().await;
    world.collect(&["deepseek"]);
    let parent = format!("session-{ONE}");
    let prompt = json!({"type":"user/message","seq":0,"data":{"source":{"kind":"user"},"content":"Select fruit"}});
    let upper = FIXTURE_ID.to_ascii_uppercase();
    for (project, id) in [
        ("orchard", ONE),
        ("orchard", &parent),
        ("orchard", FIXTURE_ID),
        ("mill", &upper),
    ] {
        let header = json!({"type":"session","version":4,"id":id});
        world.write(
            &format!(".dsh/sessions/{project}/{id}/session.v4.jsonl"),
            format!("{header}\n{prompt}\n"),
            10,
        );
    }
    let fork = [
        json!({"type":"session","version":4,"id":"Orchard/🥭","parentSession":parent,"origin":"side","isSeeded":true}),
        prompt,
        json!({"type":"assistant/message","seq":1,"data":{"message":{"id":"inherited"},"usage":{"inputTokens":10,"outputTokens":5}}}),
        json!({"type":"session/end-seed","seq":2,"data":{"inherited":true}}),
        json!({"type":"user/message","seq":3,"data":{"source":{"kind":"user"},"content":"Select pears"}}),
        json!({"type":"assistant/attempt","seq":4,"data":{"stream":[{"type":"chunk","chunk":{"type":"usage","usage":{"inputTokens":3,"outputTokens":2}}}]}}),
    ];
    world.write(
        ".dsh/sessions/orchard/Orchard~002F~D83E~DD6D/session.v4.jsonl",
        fork.map(|row| format!("{row}\n")).concat(),
        10,
    );
    world.start();
    let prefixed = "3ad25757-db64-83a4-993b-3e4230516aef";
    let child = key("deepseek", "abc86d59-c2c9-878a-bd32-db2f5fea5e80", None);
    world
        .until_collected(&[
            key("deepseek", ONE, None),
            key("deepseek", prefixed, None),
            key("deepseek", FIXTURE_ID, None),
            key("deepseek", "1bdb3a4b-857b-8d78-8e63-f30caf06be2a", None),
            child.clone(),
        ])
        .await;
    let saved = world.stored(&child);
    assert_eq!(saved.origin["forkedFrom"], prefixed);
    assert!(saved.origin["parent"].is_null());
    let events = saved.events();
    assert_eq!(events.len(), 3);
    assert_eq!(events[1]["body"], "Select pears");
    assert_eq!(events[2]["response"]["uncached"], 3);
}

const PI: &str = include_str!("fixtures/activity/pi.jsonl");
const PI_STARTED: &str = "2026-12-24T16:08:51.546Z";
const PI_FORKED: &str = "2026-12-24T16:20:00.000Z";
const PI_CONTINUED: &str = "2026-12-24T16:21:00.000Z";

fn pi_file(folder: &str, id: &str) -> String {
    format!(".pi/agent/sessions/--{folder}--/2026-12-24T16-08-51-546Z_{id}.jsonl")
}

fn pi_key(id: &str) -> &'static str {
    match id {
        FIXTURE_ID => "2172f995-4a78-8c41-952b-345d86225499",
        ONE => "c9a0dc08-54ee-8db8-94e0-627d7fc37fde",
        TWO => "7e78933b-5785-8525-a361-3176999b9a27",
        THREE => "9e65b923-faf7-8be5-ad51-b9d26d6a1ea6",
        FOUR => "b7b74596-2cea-8627-acc7-aea213f8d8be",
        "upgraded" => "a3ef82db-8103-8691-bf18-ac843a99211a",
        _ => panic!("{id} has no recorded key"),
    }
}

fn pi_header(id: &str, at: &str, original: Option<String>) -> Value {
    let mut header = json!({"type":"session","version":3,"id":id,"timestamp":at,"cwd":"/orchard"});

    if let Some(original) = original {
        header["parentSession"] = json!(original);
    }
    header
}

fn pi_message(id: &str, at: &str, message: Value) -> Value {
    json!({"type":"message","id":id,"parentId":null,"timestamp":at,"message":message})
}

fn pi_reply(id: &str, provider: &str, content: Value) -> Value {
    let message = json!({
        "role":"assistant","provider":provider,"model":"swift","content":content,
        "usage":{"input":7,"output":3,"cacheRead":0,"cacheWrite":4,"cacheWrite1h":4},
        "stopReason":"stop"
    });

    pi_message(id, PI_CONTINUED, message)
}

fn pi_fork(id: &str, original: String) -> String {
    let copied = PI.lines().skip(1).take(7).map(|row| format!("{row}\n"));
    let prompt = json!({"role":"user","content":[{"type":"text","text":"Rake the leaves."}]});
    let reply = pi_reply(
        "0000000b",
        "anthropic",
        json!([{"type":"text","text":"Raked."}]),
    );

    std::iter::once(format!("{}\n", pi_header(id, PI_FORKED, Some(original))))
        .chain(copied)
        .chain([pi_message("0000000a", PI_CONTINUED, prompt), reply].map(|row| format!("{row}\n")))
        .collect()
}

fn pi_prompt(header: Value, text: &str) -> String {
    let prompt = json!({"role":"user","content":text});

    format!(
        "{header}\n{}\n",
        pi_message("0000000a", PI_CONTINUED, prompt)
    )
}

fn reported_output(events: &[Value]) -> Vec<&Value> {
    events
        .iter()
        .filter(|event| event["kind"] == "usage")
        .map(|event| &event["response"]["output"])
        .collect()
}

#[tokio::test]
async fn pi_durations_refresh_only_pi_activity_on_upgrade() {
    let mut world = World::new().await;
    world.collect(&["pi", "codex"]);
    let pi = key("pi", pi_key(FIXTURE_ID), None);
    let other = key("codex", ONE, None);
    world.write(&pi_file("orchard", FIXTURE_ID), PI, 30);
    world.write(
        &format!(".codex/sessions/{}", codex_name(ONE)),
        codex(ONE),
        60,
    );
    world.state().takes_activity = true;
    world.start();
    world
        .until("the hub has both logs", |state| {
            [&pi, &other]
                .iter()
                .all(|id| state.stored.get(*id).is_some_and(covers_everything))
        })
        .await;
    world.stop_as_a_service_does().await;

    let previous = {
        let mut state = world.state();
        state.batches.clear();
        state.activity.clear();
        let activity = &mut state.stored.get_mut(&pi).unwrap().activity;
        activity.rows.retain(|row| row["key"] != "toolu_branch");
        activity.position["rows"] = json!(activity.rows.len());
        activity.position["reader"] = json!(3);
        activity.position.clone()
    };
    let record = saved_record(&world, ONE).await;
    let mut saved: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    for file in saved["files"].as_object_mut().unwrap().values_mut() {
        let position = &mut file["end"]["activity"]["position"];
        if position["reader"] == 4 {
            *position = previous.clone();
        }
    }
    fs::write(&record, saved.to_string()).unwrap();
    world.start();
    world
        .until("the shorter Pi call has its own finish time", |state| {
            state.stored[&pi].activity.rows.iter().any(|row| {
                row["key"] == "toolu_branch" && row["until"] == "2026-12-24T16:08:52.277Z"
            })
        })
        .await;
    world.stop_as_a_service_does().await;
    assert_eq!(world.stored(&other).activity.position["reader"], 3);
    assert!(world.state().batches.is_empty());
    assert!(
        world
            .state()
            .activity
            .iter()
            .all(|batch| batch["tool"] == "pi")
    );
}

#[tokio::test]
async fn pi_counts_a_copied_response_in_the_original_unless_the_original_is_not_collected() {
    let mut world = World::new().await;
    world.collect(&["pi"]);
    let original = pi_file("orchard", FIXTURE_ID);
    world.write(&original, PI, 30);
    world.write(
        &pi_file("mill", ONE),
        pi_fork(ONE, world.text_path(&original)),
        20,
    );
    world.write(
        &pi_file("orchard", TWO),
        pi_fork(TWO, world.text_path(&pi_file("orchard", THREE))),
        10,
    );
    let older = pi_file("orchard", "older");
    let written = PI
        .replacen("\"version\":3", "\"version\":2", 1)
        .replace(FIXTURE_ID, "older");
    world.write(&older, written, 30);
    world.write(
        &pi_file("mill", "upgraded"),
        pi_fork("upgraded", world.text_path(&older)),
        10,
    );
    world.write(
        &pi_file("orchard", FOUR),
        pi_prompt(
            pi_header(FOUR, PI_FORKED, Some(world.text_path(&original))),
            "Started beside the original",
        ),
        5,
    );
    world.start();
    let keys = [FIXTURE_ID, ONE, TWO, "upgraded", FOUR].map(|id| key("pi", pi_key(id), None));
    world.until_collected(&keys).await;
    let [first, fork, orphan, upgraded, beside] = keys.map(|key| world.stored(&key));

    assert_eq!(first.origin["folder"], "/orchard");
    assert_eq!(first.origin["forkedFrom"], Value::Null);
    assert_eq!(fork.origin["forkedFrom"], pi_key(FIXTURE_ID));
    assert_eq!(orphan.origin["forkedFrom"], pi_key(THREE));
    assert_eq!(beside.origin["forkedFrom"], Value::Null);

    assert!(bodies(&fork.events()).contains(&"There are 42 mangoes."));
    assert_eq!(reported_output(&fork.events()), [3]);
    assert_eq!(reported_output(&orphan.events()), [21, 22, 3]);
    assert_eq!(reported_output(&upgraded.events()), [21, 22, 3]);
}

#[tokio::test]
async fn pi_tells_sessions_that_share_an_id_apart_and_skips_a_version_it_does_not_know() {
    let mut world = World::new().await;
    let made_by_pi = "019f8fad-d9cb-769f-a165-70867728950e";
    world.collect(&["pi"]);
    for (file, id, text) in [
        (
            ".pi/agent/sessions/--orchard--/2026-12-24T16-12-51-546Z",
            made_by_pi,
            "In the orchard",
        ),
        (
            ".pi/agent/sessions/--mill--/2026-12-24T16-13-51-546Z",
            made_by_pi,
            "At the mill",
        ),
        (
            "harvest/2026-12-24T16-10-51-546Z",
            "picking",
            "In a shared folder",
        ),
        (
            "harvest/2026-12-24T16-11-51-546Z",
            "picking",
            "In the same folder",
        ),
    ] {
        world.write(
            &format!("{file}_{id}.jsonl"),
            pi_prompt(pi_header(id, PI_STARTED, None), text),
            10,
        );
    }
    world.write(
        ".pi/agent/sessions/--orchard--/session-2026-12-24T16-14-51-546Z.jsonl",
        pi_prompt(
            pi_header(made_by_pi, PI_STARTED, None),
            "Exported, then imported",
        ),
        10,
    );
    let mut later = pi_header(FIXTURE_ID, PI_STARTED, None);
    later["version"] = json!(4);
    world.write(
        &pi_file("orchard", FIXTURE_ID),
        pi_prompt(later, "Unknown"),
        10,
    );
    world.start_with("PI_CODING_AGENT_SESSION_DIR", "~/harvest");
    world
        .until("every session that shares an ID", |state| {
            state.counts == json!([{"tool":"pi","found":6,"collected":5}])
        })
        .await;
}

#[tokio::test]
async fn pi_leaves_out_private_content_and_names_the_provider_a_model_was_reached_through() {
    let mut world = World::new().await;
    world.collect(&["pi"]);
    let image = json!({"type":"image","data":"invented-marker-1","mimeType":"image/png"});
    let entry = |kind: &str| {
        json!({"type":kind,"id":"0000000e","parentId":null,"timestamp":PI_CONTINUED,
            "customType":"harvest","data":"invented-marker-1"})
    };
    let mut note = entry("custom_message");
    note["content"] = json!("The orchard is wet");
    let rows = [
        pi_header(FIXTURE_ID, PI_STARTED, None),
        pi_message(
            "0000000a",
            PI_CONTINUED,
            json!({"role":"user","content":[
                {"type":"text","text":"What fruit is this?"},image
            ]}),
        ),
        pi_reply(
            "0000000b",
            "github-copilot",
            json!([
                {"type":"thinking","thinking":"invented-marker-1","thinkingSignature":"invented-marker-1"},
                {"type":"text","text":"A mango.","textSignature":"invented-marker-1"},
                {"type":"toolCall","id":"call_ab|fc_cd","name":"weigh","arguments":{}}
            ]),
        ),
        pi_message(
            "0000000c",
            PI_CONTINUED,
            json!({"role":"toolResult","toolCallId":"call_ab|fc_cd",
            "toolName":"weigh","content":[image],"isError":false,
            "usage":{"input":2,"output":1,"cacheRead":0,"cacheWrite":0}}),
        ),
        pi_message(
            "0000000d",
            PI_CONTINUED,
            json!({"role":"bashExecution","excludeFromContext":true,
            "command":"echo invented-marker-1","output":"invented-marker-1"}),
        ),
        entry("custom"),
        note,
    ];
    world.write(
        &pi_file("orchard", FIXTURE_ID),
        rows.map(|row| format!("{row}\n")).concat(),
        10,
    );
    world.start();
    let id = key("pi", pi_key(FIXTURE_ID), None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let events = world.stored(&id).events();

    assert_eq!(
        bodies(&events),
        [
            "/orchard",
            "What fruit is this?\n[omitted]",
            "A mango.",
            "{}",
            "[omitted]",
            "The orchard is wet"
        ]
    );
    assert!(!json!(events).to_string().contains("invented-marker"));
    assert_eq!(events[3]["model"], "github-copilot/swift");
    assert_eq!(events[3]["response"]["cacheWriteHour"], 4);
    assert_eq!(events[4]["call"], events[5]["call"]);
    assert!(events[6]["model"].is_null());
    assert_eq!(events[6]["response"]["output"], 1);
    assert_eq!(events[6]["background"], true);
}

const KIMI: &str = include_str!("fixtures/activity/kimi-code.jsonl");
const KIMI_LATER: u64 = 1_797_600_000_000;

fn kimi_folder(session: &str) -> String {
    format!(".kimi-code/sessions/wd_orchard_0123456789ab/{session}")
}

fn kimi_log(session: &str, agent: &str) -> String {
    format!("{}/agents/{agent}/wire.jsonl", kimi_folder(session))
}

fn write_kimi_state(world: &World, session: &str, forked_from: Option<&str>) {
    let mut state = json!({"id":session,"version":2,"cwd":"/orchard","agents":{}});

    if let Some(original) = forked_from {
        state["forkedFrom"] = json!(original);
    }
    world.write(
        &format!("{}/state.json", kimi_folder(session)),
        state.to_string(),
        30,
    );
}

fn kimi_header(oldest_reader: &str) -> String {
    let header = json!({"type":"metadata","protocol_version":"1.5","created_at":KIMI_LATER,
        "min_protocol_version":oldest_reader});

    format!("{header}\n")
}

fn kimi_row(kind: &str, seconds: u64, fields: Value) -> String {
    let mut row = json!({"type":kind,"agentId":"main","time":KIMI_LATER + seconds * 1000});

    row.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    format!("{row}\n")
}

fn kimi_prompt(seconds: u64, text: &str, origin: Value) -> String {
    let content = json!([{"type":"text","text":text}]);

    kimi_row(
        "context.append_message",
        seconds,
        json!({"message":{"role":"user","content":content,"toolCalls":[],"origin":origin}}),
    )
}

fn kimi_event(seconds: u64, event: Value) -> String {
    kimi_row("context.append_loop_event", seconds, json!({"event":event}))
}

fn kimi_usage(seconds: u64, model: &str, output: u64) -> String {
    kimi_row(
        "usage.record",
        seconds,
        json!({"model":model,"usageScope":"turn",
            "usage":{"inputOther":5,"output":output,"inputCacheRead":0,"inputCacheCreation":0}}),
    )
}

fn kimi_reply(seconds: u64, step: &str, text: &str, output: u64) -> String {
    [
        kimi_event(seconds, json!({"type":"step.begin","uuid":step})),
        kimi_usage(seconds + 1, "kimi-code/k3", output),
        kimi_event(
            seconds + 1,
            json!({"type":"content.part","part":{"type":"text","text":text}}),
        ),
        kimi_event(
            seconds + 1,
            json!({"type":"step.end","uuid":step,"finishReason":"end_turn"}),
        ),
    ]
    .concat()
}

#[tokio::test]
async fn kimi_code_sends_a_session_its_subagent_and_its_fork_and_nothing_else_in_the_folder() {
    let mut world = World::new().await;
    world.collect(&["kimi-code"]);
    world.state().takes_activity = true;
    world.state().event_version = Some(2);
    let original = format!("session_{FIXTURE_ID}");
    let fork = format!("session_{ONE}");
    let imported = format!("ses_{TWO}");
    let unfinished_fork = format!("session_{THREE}");
    let newer = format!("session_{FOUR}");
    let user = || json!({"kind":"user"});
    let short = |text: &str| kimi_header("1.5") + &kimi_prompt(1, text, user());
    let forked = [
        KIMI.to_owned(),
        kimi_row("forked", 0, json!({})),
        kimi_prompt(1, "Rake the leaves again.", user()),
        kimi_reply(2, "0000ffff-0a0b-4c0d-8e0f-000000000001", "Raked.", 3),
    ];

    world.write(&kimi_log(&original, "main"), KIMI, 30);
    world.write(
        &kimi_log(&original, "agent-0"),
        kimi_header("1.5")
            + &kimi_prompt(
                1,
                "Count the figs",
                json!({"kind":"system_trigger","name":"subagent"}),
            ),
        30,
    );
    world.write(&kimi_log(&fork, "main"), forked.concat(), 20);
    world.write(&kimi_log(&imported, "main"), short("From the old CLI"), 20);
    world.write(&kimi_log("harvest", "main"), short("A named session"), 20);
    world.write(&kimi_log(&newer, "main"), kimi_header("1.6"), 20);
    world.write(&kimi_log(&unfinished_fork, "main"), KIMI, 20);
    for file in [
        "agents/main/wire.jsonl.bak",
        "agents/main/tasks/bash-1/wire.jsonl",
        "agents/main/tasks/bash-1/output.log",
        "logs/kimi-code.log",
    ] {
        world.write(
            &format!("{}/{file}", kimi_folder(&original)),
            short("invented-marker-1"),
            20,
        );
    }
    world.write(
        ".kimi-code/credentials/kimi-code.json",
        "invented-marker-1",
        20,
    );
    write_kimi_state(&world, &original, None);
    write_kimi_state(&world, &fork, Some(&original));
    write_kimi_state(&world, &imported, None);
    write_kimi_state(&world, "harvest", Some("orchard-plan"));
    write_kimi_state(&world, &newer, None);
    world.start();

    let main = |session: &str| key("kimi-code", session, None);
    let keys = [
        main(FIXTURE_ID),
        key("kimi-code", FIXTURE_ID, Some("agent-0")),
        main(ONE),
        main(TWO),
        main("56abf175-f212-8081-a1a0-bfbbf586e66e"),
    ];
    world
        .until("every readable session is described", |state| {
            state.counts == json!([{"tool":"kimi-code","found":6,"collected":5}])
                && state
                    .stored
                    .get(&keys[0])
                    .is_some_and(|stored| !stored.activity.rows.is_empty())
        })
        .await;
    let [session, subagent, fork, imported, named] = keys.map(|key| world.stored(&key));

    assert_eq!(
        session.origin,
        json!({"folder":"/orchard","repository":null,"parent":null,"forkedFrom":null})
    );
    assert_eq!(subagent.origin["parent"], FIXTURE_ID);
    assert_eq!(subagent.origin["forkedFrom"], Value::Null);
    assert_eq!(subagent.events()[1]["kind"], "user");
    assert_eq!(fork.origin["parent"], Value::Null);
    assert_eq!(fork.origin["forkedFrom"], FIXTURE_ID);
    assert_eq!(imported.origin["forkedFrom"], Value::Null);
    assert_eq!(
        named.origin["forkedFrom"],
        "8fdf4495-55f4-8686-a90a-66fac83561c1"
    );

    let copied = session.events().len();

    assert_eq!(fork.events()[..copied], session.events());
    assert_eq!(
        bodies(&fork.events()[copied..]),
        ["Rake the leaves again.", "Raked."]
    );
    assert!(
        !json!(world.state().batches)
            .to_string()
            .contains("invented-marker")
    );
}

#[tokio::test]
async fn kimi_code_reads_past_a_damaged_row_and_waits_for_a_half_written_one() {
    let mut world = World::new().await;
    world.collect(&["kimi-code"]);
    let session = format!("session_{FIXTURE_ID}");
    let path = kimi_log(&session, "main");
    let user = || json!({"kind":"user"});
    let step = "0000ffff-0a0b-4c0d-8e0f-000000000001";
    let reply = kimi_reply(3, step, "There are 42 mangoes.", 7);
    let (before_text, text) = reply.split_at(reply.find("42 mangoes").unwrap());
    let written = [
        &kimi_header("1.5"),
        &kimi_prompt(1, "Count the mangoes.", user()),
        "{\"type\":\"context.append_message\",\"mess\u{0}\n",
        &kimi_prompt(2, "And the limes.", user()),
        before_text,
    ];

    world.write(&path, written.concat(), 0);
    write_kimi_state(&world, &session, None);
    world.start();

    let id = key("kimi-code", FIXTURE_ID, None);

    world.until_collected(std::slice::from_ref(&id)).await;

    let kinds = |events: &[Value]| -> Vec<String> {
        events
            .iter()
            .map(|event| event["kind"].as_str().unwrap().to_owned())
            .collect()
    };
    let first = world.stored(&id).events();

    assert_eq!(kinds(&first), ["session", "user", "gap", "user"]);

    append(&world, &path, text);
    world.check_again();
    world
        .until("the reply is stored", |state| {
            state.stored[&id].is_complete() && state.stored[&id].events().len() > first.len()
        })
        .await;

    let events = world.stored(&id).events();

    assert_eq!(events[..first.len()], first);
    assert_eq!(kinds(&events[first.len()..]), ["assistant", "usage"]);
    assert_eq!(bodies(&events[4..]), ["There are 42 mangoes."]);
    assert_eq!(events[4]["model"], "kimi-code/k3");
    assert_eq!(events[5]["response"]["output"], 7);
}

#[tokio::test]
async fn kimi_code_reads_messages_from_its_older_versions_and_keeps_repeated_call_ids_apart() {
    let mut world = World::new().await;
    world.collect(&["kimi-code"]);
    let session = format!("session_{FIXTURE_ID}");
    let message = |message: Value| {
        let row = json!({"type":"context.append_message","message":message});

        format!("{row}\n")
    };
    let header = json!({"type":"metadata","protocol_version":"1.0","created_at":KIMI_LATER});
    let call = |uuid: &str| {
        kimi_event(
            4,
            json!({"type":"tool.call","uuid":uuid,"toolCallId":"Bash:0","name":"Bash",
                "args":{"command":"ls"}}),
        )
    };
    let result = |output: &str| {
        kimi_event(
            5,
            json!({"type":"tool.result","toolCallId":"Bash:0",
                "result":{"output":[{"type":"text","text":output},{"type":"image_url"}]}}),
        )
    };
    let rows = [
        format!("{header}\n"),
        message(json!({"role":"system","content":[{"type":"text","text":"invented-marker-1"}]})),
        message(
            json!({"role":"user","content":[{"type":"text","text":"Weigh this"},
            {"type":"image_url","imageUrl":{"url":"data:invented-marker-1"}}]}),
        ),
        message(json!({"role":"assistant","content":[
            {"type":"think","think":"invented-marker-1"},{"type":"text","text":"Weighing."}],
        "toolCalls":[
            {"type":"function","id":"a","function":{"name":"Bash","arguments":"{\"command\":\"weigh\"}"}},
            {"type":"function","id":"b","name":"Read","arguments":"{\"path\":\"x\"}"}
        ]})),
        message(json!({"role":"tool","toolCallId":"a","toolCalls":[],
            "content":[{"type":"text","text":"3 kg"}]})),
        call("11111111-0a0b-4c0d-8e0f-000000000001"),
        result("first"),
        call("22222222-0a0b-4c0d-8e0f-000000000001"),
        result("second"),
        kimi_usage(6, "anthropic/claude-opus-5-6", 1),
        kimi_event(7, json!({"type":"step.end"})),
        kimi_usage(8, "openrouter/swift", 1),
        kimi_event(9, json!({"type":"step.end"})),
    ];

    world.write(&kimi_log(&session, "main"), rows.concat(), 20);
    write_kimi_state(&world, &session, None);
    world.start();

    let id = key("kimi-code", FIXTURE_ID, None);

    world.until_collected(std::slice::from_ref(&id)).await;

    let events = world.stored(&id).events();
    let calls: Vec<_> = events
        .iter()
        .filter_map(|event| event["call"].as_str())
        .collect();
    let models: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "usage")
        .map(|event| event["model"].as_str().unwrap())
        .collect();

    assert_eq!(
        bodies(&events)[1..],
        [
            "Weigh this\n[omitted]",
            "Weighing.",
            "{\"command\":\"weigh\"}",
            "{\"path\":\"x\"}",
            "3 kg",
            "{\"command\":\"ls\"}",
            "first\n[omitted]",
            "{\"command\":\"ls\"}",
            "second\n[omitted]"
        ]
    );
    assert_eq!(calls[..3], ["a", "b", "a"]);
    assert_eq!(calls[3], calls[4]);
    assert_eq!(calls[5], calls[6]);
    assert_ne!(calls[3], calls[5]);
    assert_eq!(models, ["claude-opus-5-6", "openrouter/swift"]);
    assert_eq!(events[1]["at"], "2026-12-18T13:20:00.000Z");
    assert!(!json!(events).to_string().contains("invented-marker"));
}

const ANTIGRAVITY: &str = include_str!("fixtures/activity/antigravity.jsonl");
const ANTIGRAVITY_DATABASE: &str = include_str!("fixtures/activity/antigravity.sql");
const ANTIGRAVITY_HOME: &str = ".gemini/antigravity-cli";

fn antigravity_log(session: &str) -> String {
    antigravity_log_in(ANTIGRAVITY_HOME, session)
}

fn antigravity_log_in(home: &str, session: &str) -> String {
    format!("{home}/brain/{session}/.system_generated/logs/transcript_full.jsonl")
}

fn antigravity_database(world: &World, session: &str, contents: &str) -> rusqlite::Connection {
    antigravity_database_in(world, ANTIGRAVITY_HOME, session, contents)
}

fn antigravity_database_in(
    world: &World,
    home: &str,
    session: &str,
    contents: &str,
) -> rusqlite::Connection {
    let path = world.path(&format!("{home}/conversations/{session}.db"));

    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.pragma_update(None, "journal_mode", "wal").unwrap();
    db.execute_batch(contents).unwrap();
    db
}

fn protobuf_text(field: u8, text: &[u8]) -> Vec<u8> {
    let tag = field << 3 | 2;
    let tag = if tag < 0x80 {
        vec![tag]
    } else {
        vec![tag, field >> 4]
    };

    [&tag[..], &[text.len().try_into().unwrap()], text].concat()
}

fn antigravity_usage(response: &str, output: &[u8]) -> Vec<u8> {
    [
        &[2 << 3, output[0], 3 << 3],
        output,
        &protobuf_text(11, response.as_bytes()),
    ]
    .concat()
}

fn antigravity_retry(usage: &[u8]) -> Vec<u8> {
    protobuf_text(2, usage)
}

fn antigravity_generation_of(step: u8, chat: &[u8]) -> Vec<u8> {
    [protobuf_text(1, chat), protobuf_text(2, &[step])].concat()
}

fn antigravity_generation(step: u8, response: &str, output: u8) -> Vec<u8> {
    antigravity_generation_of(
        step,
        &protobuf_text(4, &antigravity_usage(response, &[output])),
    )
}

fn usage_counted(stored: &support::Stored) -> Vec<(String, u64)> {
    stored
        .events()
        .iter()
        .filter(|event| event["kind"] == "usage")
        .map(|event| {
            let response = &event["response"];

            (
                response["message"].as_str().unwrap().to_owned(),
                response["output"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn antigravity_step(step: u64, source: &str, kind: &str, content: &str) -> String {
    let row = json!({"step_index":step,"source":source,"type":kind,"status":"DONE",
        "created_at":format!("2026-12-18T09:00:{step:02}Z"),"content":content});

    format!("{row}\n")
}

fn antigravity_prompt(step: u64, text: &str) -> String {
    let content = format!("<USER_REQUEST>\n{text}\n</USER_REQUEST>");

    antigravity_step(step, "USER_EXPLICIT", "USER_INPUT", &content)
}

fn antigravity_reply(step: u64, text: &str) -> String {
    antigravity_step(step, "MODEL", "PLANNER_RESPONSE", text)
}

#[tokio::test]
async fn antigravity_sends_a_session_its_subagent_and_its_fork_and_nothing_else_in_the_folder() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    world.state().takes_activity = true;
    world.state().event_version = Some(2);
    let secret = "invented-marker-1";
    let forked = ANTIGRAVITY.to_owned() + &antigravity_prompt(27, "Rake the leaves again.");
    let _session = antigravity_database(&world, FIXTURE_ID, ANTIGRAVITY_DATABASE);
    let subagent = antigravity_database(&world, ONE, ANTIGRAVITY_DATABASE);
    let fork = antigravity_database(&world, TWO, ANTIGRAVITY_DATABASE);
    let started_by = protobuf_text(5, FIXTURE_ID.as_bytes());
    let copied_from = [vec![5 << 3, 2], protobuf_text(6, FIXTURE_ID.as_bytes())].concat();

    subagent
        .execute("update trajectory_metadata_blob set data=?1", [&started_by])
        .unwrap();
    subagent.execute("delete from gen_metadata", []).unwrap();
    fork.execute("insert into parent_references values(0,?1)", [&copied_from])
        .unwrap();
    world.write(&antigravity_log(FIXTURE_ID), ANTIGRAVITY, 30);
    world.write(
        &antigravity_log(ONE),
        antigravity_prompt(0, "Count the limes.") + &antigravity_reply(1, "7."),
        30,
    );
    world.write(&antigravity_log(TWO), forked, 20);
    for file in [
        format!("{ANTIGRAVITY_HOME}/brain/{FIXTURE_ID}/.system_generated/logs/transcript.jsonl"),
        format!("{ANTIGRAVITY_HOME}/brain/{FIXTURE_ID}/.system_generated/tasks/task-16.log"),
        format!("{ANTIGRAVITY_HOME}/brain/{FIXTURE_ID}/plan.md"),
        format!("{ANTIGRAVITY_HOME}/conversations/{THREE}.pb"),
        format!("{ANTIGRAVITY_HOME}/history.jsonl"),
        antigravity_log("tempmediaStorage"),
        ".gemini/oauth_creds.json".to_owned(),
    ] {
        world.write(&file, antigravity_prompt(0, secret), 20);
    }
    world.start();

    let keys = [FIXTURE_ID, ONE, TWO].map(|session| key("antigravity", session, None));

    world
        .until("every session is described", |state| {
            state.counts == json!([{"tool":"antigravity","found":3,"collected":3}])
                && keys.iter().all(|key| {
                    let stored = state.stored.get(key);

                    stored.is_some_and(|stored| !stored.activity.rows.is_empty())
                })
        })
        .await;
    let [session, subagent, fork] = keys.map(|key| world.stored(&key));
    let examples: Value = serde_json::from_str(include_str!(
        "../../../packages/protocol/src/domain/history.recorded.json"
    ))
    .unwrap();
    let copied = session.events().len();
    let first_turn = |stored: &Stored| {
        let mut rows = stored.activity.rows.iter();

        rows.find(|row| row["kind"] == "turn").unwrap()["key"].clone()
    };

    assert_eq!(first_turn(&fork), first_turn(&session));
    assert_ne!(first_turn(&subagent), first_turn(&session));
    assert_eq!(
        bodies(&session.events()),
        bodies(examples["antigravity"].as_array().unwrap())
    );
    assert_eq!(
        session.origin,
        json!({"folder":"/orchard one","repository":null,"parent":null,"forkedFrom":null})
    );
    assert_eq!(subagent.origin["parent"], FIXTURE_ID);
    assert_eq!(subagent.origin["forkedFrom"], Value::Null);
    assert_eq!(fork.origin["parent"], Value::Null);
    assert_eq!(fork.origin["forkedFrom"], FIXTURE_ID);
    assert_eq!(bodies(&fork.events()[copied..]), ["Rake the leaves again."]);
    assert_eq!(usage_counted(&fork), usage_counted(&session));
    assert!(!json!(world.state().batches).to_string().contains(secret));
}

fn files_below(folder: &Path) -> Vec<PathBuf> {
    let mut found: Vec<_> = folder
        .read_dir()
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .flat_map(|path| {
            if path.is_dir() {
                files_below(&path)
            } else {
                vec![path]
            }
        })
        .collect();

    found.sort();
    found
}

#[tokio::test]
async fn antigravity_collects_each_session_once_from_every_app_that_runs_it() {
    let mut world = World::new().await;
    let profiles = ".t3/userdata/providers/antigravity";
    let homes = [
        ANTIGRAVITY_HOME.to_owned(),
        ".gemini/antigravity".to_owned(),
        ".gemini/antigravity-insiders".to_owned(),
        format!("{profiles}/{}/antigravity-acp", "a1".repeat(32)),
        format!("{profiles}/{}/antigravity-acp", "b2".repeat(32)),
        format!(
            ".t3/dev/providers/antigravity/{}/antigravity-acp",
            "a1".repeat(32)
        ),
    ];
    let sessions = [1, 2, 3, 4, 5, 6].map(|n| format!("0f8fad5b-d9cb-469f-a165-{n:012}"));
    let keys = sessions
        .each_ref()
        .map(|session| key("antigravity", session, None));

    world.collect(&["antigravity"]);
    for (home, session) in homes.iter().zip(&sessions) {
        world.write(&antigravity_log_in(home, session), ANTIGRAVITY, 30);
        antigravity_database_in(&world, home, session, ANTIGRAVITY_DATABASE);
    }
    let copied = &sessions[0];
    world.write(&antigravity_log_in(&homes[3], copied), ANTIGRAVITY, 20);
    antigravity_database_in(&world, &homes[3], copied, ANTIGRAVITY_DATABASE);
    world.write(
        &antigravity_log_in(".gemini/antigravitybackup", THREE),
        ANTIGRAVITY,
        30,
    );
    let folders = [".gemini", ".t3"].map(|folder| world.path(folder));
    let before = folders.each_ref().map(|folder| files_below(folder));

    world.start();
    world
        .until("each session is counted once", |state| {
            state.counts == json!([{"tool":"antigravity","found":6,"collected":6}])
        })
        .await;

    for key in &keys {
        let stored = world.stored(key);

        assert_eq!(stored.origin["folder"], "/orchard one");
        assert_eq!(
            usage_counted(&stored),
            usage_counted(&world.stored(&keys[0]))
        );
        assert!(!usage_counted(&stored).is_empty());
    }
    assert_eq!(folders.each_ref().map(|folder| files_below(folder)), before);
}

#[tokio::test]
async fn antigravity_waits_for_shared_memory_instead_of_missing_changes_or_adding_files() {
    let mut world = World::new().await;
    let [open, waiting] = [ONE, TWO].map(|session| key("antigravity", session, None));
    let conversations = world.path(&format!("{ANTIGRAVITY_HOME}/conversations"));
    let copy = |extension: &str| {
        fs::copy(
            conversations.join(format!("{ONE}.{extension}")),
            conversations.join(format!("{TWO}.{extension}")),
        )
        .unwrap()
    };
    let _writer = antigravity_database(&world, ONE, ANTIGRAVITY_DATABASE);

    copy("db");
    assert!(copy("db-wal") > 0);
    for session in [ONE, TWO] {
        world.write(&antigravity_log(session), ANTIGRAVITY, 30);
    }
    world.collect(&["antigravity"]);
    let before = files_below(&conversations);

    world.start();
    world
        .until("the other session waits", |state| {
            state.counts == json!([{"tool":"antigravity","found":2,"collected":1}])
        })
        .await;
    assert!(!world.state().stored.contains_key(&waiting));
    assert_eq!(files_below(&conversations), before);

    copy("db-shm");
    world.check_again();
    world
        .until_collected(&[open.clone(), waiting.clone()])
        .await;

    let counted = usage_counted(&world.stored(&open));

    assert!(!counted.is_empty());
    assert_eq!(usage_counted(&world.stored(&waiting)), counted);
}

#[tokio::test]
async fn antigravity_collects_late_task_output_only_for_its_running_command() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let task = |session: &str| {
        format!("{ANTIGRAVITY_HOME}/brain/{session}/.system_generated/tasks/task-15.log")
    };
    let log = antigravity_log(ONE);
    world.write(&log, ANTIGRAVITY, 30);
    world.write(&antigravity_log(TWO), ANTIGRAVITY, 30);
    world.write(&antigravity_log(THREE), ANTIGRAVITY, 30);
    world.write("unrelated/task-15.log", "private marker", 40);
    let linked = world.path(&task(TWO));
    fs::create_dir_all(linked.parent().unwrap()).unwrap();
    symlink(world.path("unrelated/task-15.log"), linked).unwrap();
    symlink(
        world.path("unrelated"),
        world.path(&task(THREE)).parent().unwrap(),
    )
    .unwrap();
    world.write(&task(ONE), "Watering started.", 0);
    world.start();

    let keys = [ONE, TWO, THREE].map(|session| key("antigravity", session, None));
    world.until_collected(&keys).await;
    let earlier = world.stored(&keys[0]).events();
    let result = |events: &[Value]| {
        events
            .iter()
            .find(|e| {
                e["kind"] == "result"
                    && e["body"]
                        .as_str()
                        .is_some_and(|text| text.contains("task-15"))
            })
            .unwrap()["body"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert!(!result(&earlier).contains("Watering started."));
    assert!(
        !json!(world.state().batches)
            .to_string()
            .contains("private marker")
    );

    let next = antigravity_prompt(27, "Count the flowers.");
    world.write(&log, format!("{ANTIGRAVITY}{next}"), 0);
    world.check_again();
    world
        .until("the new prompt while the command is active", |state| {
            let session = &state.stored[&keys[0]];
            session.is_complete() && bodies(&session.events()).contains(&"Count the flowers.")
        })
        .await;
    assert!(!result(&world.stored(&keys[0]).events()).contains("Watering started."));

    world.write(
        &task(ONE),
        "Watering finished.\npassword: orchard-1234!",
        35,
    );
    world.check_again();
    world
        .until("the later command output", |state| {
            state.stored.get(&keys[0]).is_some_and(|session| {
                session.is_complete()
                    && session.events().iter().any(|e| {
                        e["body"]
                            .as_str()
                            .is_some_and(|text| text.contains("Watering finished."))
                    })
            })
        })
        .await;
    let updated = world.stored(&keys[0]).events();
    assert_eq!(updated.len(), earlier.len() + 1);
    assert!(result(&updated).contains("[redacted]"));
    assert!(!result(&updated).contains("orchard"));
}

#[tokio::test]
async fn antigravity_reads_past_a_damaged_row_and_without_a_readable_database() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let half_written = antigravity_reply(3, "There are 42 mangoes.");
    let log = [
        &antigravity_prompt(0, "Count the mangoes."),
        "{\"step_index\":1,\"typ\u{0}\n",
        &antigravity_reply(2, "Counting."),
        &half_written[..half_written.len() / 2],
    ]
    .concat();
    let sessions = [FIXTURE_ID, ONE, TWO, THREE];
    let unreadable_generation = "create table trajectory_metadata_blob(id text,data blob);
        create table gen_metadata(idx integer primary key,data blob,size integer);
        insert into gen_metadata values(0,x'0aff',2);";

    for session in sessions {
        world.write(&antigravity_log(session), &log, 30);
    }
    world.write(
        &format!("{ANTIGRAVITY_HOME}/conversations/{ONE}.db"),
        "not a database",
        30,
    );
    antigravity_database(&world, TWO, "create table later(version integer)");
    antigravity_database(&world, THREE, unreadable_generation);
    world.start();

    let keys = sessions.map(|session| key("antigravity", session, None));

    world.until_collected(&keys).await;

    for key in &keys {
        let events = world.stored(key).events();
        let kinds: Vec<_> = events.iter().map(|event| &event["kind"]).collect();

        assert_eq!(kinds, ["session", "user", "gap", "assistant"], "{key}");
        assert_eq!(bodies(&events)[1..], ["Count the mangoes.", "Counting."]);
    }
}

#[tokio::test]
async fn antigravity_counts_each_attempt_once_and_reads_a_database_with_damaged_rows() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let retried = |primary: &[u8], retries: &[&[u8]]| {
        let retries = retries
            .iter()
            .flat_map(|retry| protobuf_text(17, &antigravity_retry(retry)));

        protobuf_text(4, primary)
            .into_iter()
            .chain(retries)
            .collect::<Vec<_>>()
    };
    let unnamed = |output: u8| vec![2 << 3, 5, 3 << 3, output];
    let too_many = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
    let attempt = |model: u8, response: &str, output: u8| {
        [vec![1 << 3, model], antigravity_usage(response, &[output])].concat()
    };
    let shown = |name: &str, chat: Vec<u8>| [protobuf_text(21, name.as_bytes()), chat].concat();
    let sum = shown(
        "Gemini 3.1 Pro (High)",
        retried(
            &attempt(1, "sum", 30),
            &[&attempt(1, "sum", 10), &attempt(2, "part", 20)],
        ),
    );
    let counted_in_sum = protobuf_text(28, &antigravity_retry(&antigravity_usage("part", &[20])));
    let fuller = protobuf_text(9, &antigravity_usage("last", &[8]));
    let switched = shown(
        "Gemini 3.8 Flash (High)",
        retried(&attempt(1, "answer", 3), &[&attempt(2, "earlier", 3)]),
    );
    let without_a_step =
        |model: &str| protobuf_text(1, &shown(model, protobuf_text(4, &unnamed(2))));
    let step_model = protobuf_text(24, &protobuf_text(12, b"gemini-3.1-pro-low"));
    let mirrored = retried(&unnamed(7), &[&unnamed(7), &unnamed(7)]);
    let fuller_unnamed = [step_model.clone(), protobuf_text(9, &unnamed(8))].concat();
    let unnamed_attempt = |output: u8| vec![2 << 3, output, 3 << 3, output];
    let unnamed_sum = retried(
        &unnamed_attempt(30),
        &[
            &unnamed_attempt(10),
            &[vec![1 << 3, 2], unnamed_attempt(20)].concat(),
        ],
    );
    let counted_in_unnamed_sum = protobuf_text(28, &antigravity_retry(&unnamed_attempt(20)));
    let corrected_sum = shown(
        "Gemini 3.1 Pro (High)",
        retried(
            &antigravity_usage("kept", &[30]),
            &[
                &antigravity_usage("kept", &[10]),
                &antigravity_usage("corrected", &[20]),
            ],
        ),
    );
    let correction = protobuf_text(
        28,
        &antigravity_retry(&antigravity_usage("corrected", &[21])),
    );
    let step = [
        step_model.clone(),
        protobuf_text(9, &antigravity_usage("step", &[9])),
        protobuf_text(28, &antigravity_retry(&antigravity_usage("retry", &[4]))),
    ]
    .concat();
    let db = antigravity_database(
        &world,
        FIXTURE_ID,
        "create table trajectory_metadata_blob(id text,data blob);
         create table steps(idx integer primary key,metadata blob);
         create table gen_metadata(idx integer primary key,data blob,size integer);
         insert into gen_metadata values(3,null,0),(4,'text',0);",
    );
    let folder = protobuf_text(7, b"file:///orchard");

    db.execute(
        "insert into trajectory_metadata_blob values('main',?1)",
        [folder],
    )
    .unwrap();
    for (index, metadata) in [
        (1, counted_in_sum),
        (5, step),
        (9, fuller),
        (13, fuller_unnamed),
        (15, step_model),
        (17, counted_in_unnamed_sum),
        (19, correction),
    ] {
        db.execute(
            "insert into steps values(?1,?2)",
            rusqlite::params![index, metadata],
        )
        .unwrap();
    }
    for (index, generation) in [
        (0, antigravity_generation_of(1, &sum)),
        (1, antigravity_generation_of(3, &mirrored)),
        (2, antigravity_generation_of(5, &[])),
        (
            5,
            antigravity_generation_of(
                7,
                &protobuf_text(4, &antigravity_usage("damaged", &too_many)),
            ),
        ),
        (6, antigravity_generation(9, "last", 6)),
        (7, antigravity_generation_of(11, &switched)),
        (
            8,
            antigravity_generation_of(13, &protobuf_text(4, &unnamed(6))),
        ),
        (9, antigravity_generation(15, "counts only", 5)),
        (13, antigravity_generation_of(17, &unnamed_sum)),
        (14, antigravity_generation_of(19, &corrected_sum)),
        (10, without_a_step("Claude Opus 4.6")),
        (11, without_a_step("Gemini 3.1 Pro")),
        (12, without_a_step("Gemini 3.1 Pro")),
    ] {
        db.execute(
            "insert into gen_metadata values(?1,?2,0)",
            rusqlite::params![index, generation],
        )
        .unwrap();
    }
    let path = antigravity_log(FIXTURE_ID);
    let rest: String = (0..11)
        .flat_map(|turn| {
            [
                antigravity_prompt(turn * 2, "Count."),
                antigravity_reply(turn * 2 + 1, "Counted."),
            ]
        })
        .skip(1)
        .collect();

    world.write(&path, antigravity_prompt(0, "Count."), 0);
    world.start();

    let id = key("antigravity", FIXTURE_ID, None);

    world.until_collected(std::slice::from_ref(&id)).await;

    append(&world, &path, &rest);
    world.check_again();
    world
        .until("every reply is stored", |state| {
            let stored = &state.stored[&id];

            stored.is_complete() && bodies(&stored.events()).len() == 23
        })
        .await;

    let session = world.stored(&id);
    let counted: Vec<_> = session
        .events()
        .iter()
        .filter(|event| event["kind"] == "usage")
        .map(|event| json!([event["response"]["output"], event["model"]]))
        .collect();
    let keys: HashSet<_> = usage_counted(&session)
        .into_iter()
        .map(|(key, _)| key)
        .collect();

    assert_eq!(
        json!(counted),
        json!([
            [2, "claude-opus-4-6"],
            [2, "gemini-3.1-pro"],
            [2, "gemini-3.1-pro"],
            [20, null],
            [10, "gemini-3.1-pro"],
            [7, null],
            [7, null],
            [4, "gemini-3.1-pro"],
            [9, "gemini-3.1-pro"],
            [8, null],
            [3, null],
            [3, "gemini-3.8-flash"],
            [8, "gemini-3.1-pro"],
            [5, "gemini-3.1-pro"],
            [20, null],
            [10, null],
            [21, "gemini-3.1-pro"],
            [10, "gemini-3.1-pro"]
        ])
    );
    assert_eq!(keys.len(), counted.len());
    assert_eq!(session.events().last().unwrap()["model"], Value::Null);
    assert_eq!(session.origin["folder"], "/orchard");
}

#[tokio::test]
async fn antigravity_matches_results_that_arrive_early_out_of_order_or_after_a_damaged_one() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    world.state().takes_activity = true;
    let reply = |step: u64, calls: Value| {
        let row = json!({"step_index":step,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE",
            "created_at":format!("2026-12-18T09:00:{step:02}Z"),"tool_calls":calls});

        format!("{row}\n")
    };
    let failed = antigravity_step(6, "MODEL", "GREP_SEARCH", "No limes").replace("DONE", "ERROR");
    let log = [
        antigravity_prompt(0, "Count the limes."),
        reply(
            1,
            json!([
                {"name":"list_dir","args":{"DirectoryPath":"/orchard"}},
                {"name":"write_file","args":{"Path":"/orchard/limes.txt","Content":"7\nlimes\n"}}
            ]),
        ),
        "{\"step_index\":2,\"typ\n".to_owned(),
        antigravity_step(3, "MODEL", "CODE_ACTION", "Created"),
        failed,
        antigravity_step(5, "MODEL", "LIST_DIRECTORY", "Unmatched"),
        reply(
            4,
            json!([{"name":5,"args":{}},{"name":"grep_search","args":{"Query":"limes"}}]),
        ),
        antigravity_step(9, "MODEL", "GREP_SEARCH", "7 lemons").replace("DONE", "ERROR"),
        reply(
            8,
            json!([
                {"name":"view_file","args":{"AbsolutePath":"/orchard/lemons.txt"}},
                {"name":"search_web","args":{"query":"lemons"}},
                {"name":"grep_search","args":{"Query":"lemons"}}
            ]),
        ),
        antigravity_step(10, "MODEL", "SEARCH_WEB", "Lemons"),
        antigravity_step(11, "MODEL", "VIEW_FILE", "1: 7 lemons"),
        antigravity_reply(12, "There are none."),
        reply(
            13,
            json!([
                {"name":"run_command","args":{"CommandLine":"weigh limes"}},
                {"name":"list_permissions","args":{}},
                {"name":"read_file","args":{"AbsolutePath":"/orchard/scales.txt"}}
            ]),
        ),
        antigravity_step(14, "MODEL", "GENERIC", "Weighing is allowed"),
        antigravity_step(15, "MODEL", "VIEW_FILE", "1: broken"),
        antigravity_step(16, "MODEL", "RUN_COMMAND", "No scales").replace("DONE", "ERROR"),
        reply(
            17,
            json!([
                {"name":"write_file","args":{"Path":"/orchard/pears.txt","Content":"6"}},
                {"name":"run_command","args":{"CommandLine":"weigh pears"}},
                {"name":"list_permissions","args":{}}
            ]),
        ),
        format!(
            "{}\n",
            json!({"step_index":18,"source":"MODEL","type":"GENERIC",
            "status":"DONE","exit_code":1,"content":"Missing weights"})
        ),
        antigravity_step(19, "MODEL", "GENERIC", "Allowed"),
        antigravity_step(20, "MODEL", "CODE_ACTION", "Saved"),
    ]
    .concat();

    world.write(&antigravity_log(FIXTURE_ID), log, 30);
    world.start();

    let id = key("antigravity", FIXTURE_ID, None);

    world
        .until("the session is described", |state| {
            state.stored.get(&id).is_some_and(|stored| {
                let rows = &stored.activity.rows;

                stored.is_complete() && rows.iter().any(|row| row["outcome"] == "finished")
            })
        })
        .await;

    let session = world.stored(&id);
    let events = session.events();
    let call_named = |name: &str| {
        let call = events.iter().find(|event| event["name"] == name).unwrap();

        call["call"].clone()
    };
    let results: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "result")
        .map(|event| (event["call"].clone(), event["body"].as_str().unwrap()))
        .collect();
    let (written, searched) = (call_named("write_file"), call_named("grep_search"));
    let viewed = call_named("view_file");
    let last_call =
        |name: &str| events.iter().rfind(|event| event["name"] == name).unwrap()["call"].clone();
    let lemons = last_call("grep_search");
    let last = |call: &Value| {
        let rows = &session.activity.rows;

        rows.iter()
            .rev()
            .find(|row| row["key"] == *call)
            .unwrap_or_else(|| panic!("{call} has no activity in {rows:#?}"))
            .clone()
    };

    assert_eq!(
        results,
        [
            (written.clone(), "Created"),
            (searched.clone(), "No limes"),
            (lemons.clone(), "7 lemons"),
            (call_named("search_web"), "Lemons"),
            (viewed.clone(), "1: 7 lemons"),
            (call_named("list_permissions"), "Weighing is allowed"),
            (call_named("read_file"), "1: broken"),
            (call_named("run_command"), "No scales"),
            (last_call("run_command"), "Missing weights"),
            (last_call("list_permissions"), "Allowed"),
            (last_call("write_file"), "Saved"),
        ]
    );
    assert_eq!(
        last(&written)["files"],
        json!([{"path":"/orchard/limes.txt","added":2,"removed":0}])
    );
    assert_eq!(last(&searched)["outcome"], "failed");
    assert_eq!(last(&lemons)["outcome"], "failed");
    assert_eq!(last(&call_named("run_command"))["outcome"], "failed");
    assert_eq!(last(&last_call("run_command"))["exitCode"], 1);
    assert_eq!(last(&last_call("write_file"))["files"][0]["added"], 1);
    assert!(session.activity.rows.iter().all(|row| row["key"] != viewed));
}

#[tokio::test]
async fn antigravity_counts_an_unnamed_response_once_when_its_generation_is_saved_later() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let path = antigravity_log(FIXTURE_ID);
    let db = antigravity_database(
        &world,
        FIXTURE_ID,
        "create table steps(idx integer primary key,metadata blob);
         create table gen_metadata(idx integer primary key,data blob,size integer);",
    );
    let usage = [2 << 3, 5, 3 << 3, 7];

    db.execute("insert into steps values(1,?1)", [protobuf_text(9, &usage)])
        .unwrap();
    world.write(
        &path,
        antigravity_prompt(0, "Count.") + &antigravity_reply(1, "One."),
        0,
    );
    world.start();

    let id = key("antigravity", FIXTURE_ID, None);

    world.until_collected(std::slice::from_ref(&id)).await;

    let first = usage_counted(&world.stored(&id));

    assert_eq!(first.len(), 1);
    db.execute(
        "insert into gen_metadata values(0,?1,0)",
        [antigravity_generation_of(1, &protobuf_text(4, &usage))],
    )
    .unwrap();
    append(&world, &path, &antigravity_prompt(2, "And again."));
    world.check_again();
    world
        .until("the next prompt is stored", |state| {
            let stored = &state.stored[&id];

            stored.is_complete() && bodies(&stored.events()).contains(&"And again.")
        })
        .await;
    assert_eq!(usage_counted(&world.stored(&id)), first);
}

#[tokio::test]
async fn antigravity_counts_a_reply_whose_tokens_are_saved_after_its_text() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let path = antigravity_log(FIXTURE_ID);
    let db = antigravity_database(
        &world,
        FIXTURE_ID,
        "create table trajectory_metadata_blob(id text,data blob);
         create table gen_metadata(idx integer primary key,data blob,size integer);",
    );
    let save = |index: i64, generation: Vec<u8>| {
        db.execute(
            "insert into gen_metadata values(?1,?2,0)",
            rusqlite::params![index, generation],
        )
        .unwrap();
    };
    let id = key("antigravity", FIXTURE_ID, None);
    let expected = [
        ("antigravity:first".to_owned(), 7),
        ("antigravity:second".to_owned(), 9),
    ];

    world.write(
        &path,
        antigravity_prompt(0, "Count.") + &antigravity_reply(1, "One."),
        0,
    );
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    assert_eq!(usage_counted(&world.stored(&id)), []);

    save(0, antigravity_generation(1, "first", 7));
    save(1, antigravity_generation(3, "second", 9));
    append(
        &world,
        &path,
        &(antigravity_prompt(2, "And again.") + &antigravity_reply(3, "Two.")),
    );
    world.check_again();
    world
        .until("both replies' tokens are stored", |state| {
            state.stored[&id].is_complete() && usage_counted(&state.stored[&id]) == expected
        })
        .await;

    let database = format!("{ANTIGRAVITY_HOME}/conversations/{FIXTURE_ID}.db");

    for file in [path, format!("{database}-wal"), database] {
        fs::File::options()
            .write(true)
            .open(world.path(&file))
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(20 * 60))
            .unwrap();
    }
    world.check_again();
    world
        .until("the finished session is read again in order", |state| {
            let events = state.stored[&id].events();
            let kinds: Vec<_> = events.iter().map(|event| &event["kind"]).collect();

            state.stored[&id].is_complete()
                && kinds
                    == [
                        "session",
                        "user",
                        "assistant",
                        "usage",
                        "user",
                        "assistant",
                        "usage",
                    ]
        })
        .await;
    assert_eq!(usage_counted(&world.stored(&id)), expected);
}

#[tokio::test]
async fn kimi_code_keeps_late_tokens_with_their_reply_and_skill_text_out_of_the_prompt() {
    let mut world = World::new().await;
    world.collect(&["kimi-code"]);
    world.state().event_version = Some(2);
    let session = format!("session_{FIXTURE_ID}");
    let reply = |seconds: u64, step: &str, text: &str, output: u64| {
        [
            kimi_event(seconds, json!({"type":"step.begin","uuid":step})),
            kimi_event(
                seconds,
                json!({"type":"content.part","part":{"type":"text","text":text}}),
            ),
            kimi_event(seconds, json!({"type":"step.end","uuid":step})),
            kimi_usage(seconds, "kimi-code/k3", output),
        ]
        .concat()
    };
    let prompt = |seconds: u64, skill: Value, typed: &str| {
        let message = json!({"role":"user","content":[skill,{"type":"text","text":typed}],
            "origin":{"kind":"user","skillActivations":[{"skillName":"prune"}]}});

        kimi_row(
            "context.append_message",
            seconds,
            json!({"message":message}),
        )
    };
    let rows = [
        kimi_header("1.1"),
        prompt(
            1,
            json!({"type":"text","text":"How to prune"}),
            "Prune the pears.",
        ),
        reply(2, "11111111-0a0b-4c0d-8e0f-000000000001", "Pruning.", 3),
        prompt(
            3,
            json!({"type":"text","text":"How to prune","meta":{"source":"skill activation"}}),
            "Prune the figs.",
        ),
        reply(4, "22222222-0a0b-4c0d-8e0f-000000000001", "Pruned.", 5),
    ];

    world.write(&kimi_log(&session, "main"), rows.concat(), 20);
    write_kimi_state(&world, &session, None);
    world.start();

    let id = key("kimi-code", FIXTURE_ID, None);

    world.until_collected(std::slice::from_ref(&id)).await;

    let events = world.stored(&id).events();
    let shown: Vec<_> = events[1..]
        .iter()
        .map(|event| {
            let shown = event.get("body").unwrap_or(&event["response"]["output"]);

            (event["kind"].as_str().unwrap(), shown.clone())
        })
        .collect();

    assert_eq!(
        shown,
        [
            ("user", json!("Prune the pears.")),
            ("developer", json!("How to prune")),
            ("assistant", json!("Pruning.")),
            ("usage", json!(3)),
            ("user", json!("Prune the figs.")),
            ("developer", json!("How to prune")),
            ("assistant", json!("Pruned.")),
            ("usage", json!(5)),
        ]
    );
}

#[tokio::test]
async fn kimi_code_tells_apart_background_commands_and_records_a_message_taken_back() {
    let mut world = World::new().await;
    world.collect(&["kimi-code"]);
    world.state().takes_activity = true;
    let session = format!("session_{FIXTURE_ID}");
    let background = |seconds: u64, uuid: &str, task: &str| {
        [
            kimi_event(
                seconds,
                json!({"type":"tool.call","uuid":uuid,"toolCallId":"Bash:0","name":"Bash",
                    "args":{"command":task}}),
            ),
            kimi_row(
                "task.started",
                seconds,
                json!({"info":{"taskId":task,"parentToolCallId":"Bash:0"}}),
            ),
            kimi_event(
                seconds,
                json!({"type":"tool.result","toolCallId":"Bash:0","result":{"output":"running"}}),
            ),
        ]
        .concat()
    };
    let ended = |seconds: u64, task: &str, code: u64| {
        kimi_row(
            "task.terminated",
            seconds,
            json!({"info":{"taskId":task,"parentToolCallId":"Bash:0",
                "status":"completed","exitCode":code}}),
        )
    };
    let ended_before_its_result = |seconds: u64, uuid: &str, task: &str, detached: bool| {
        let info = |status: &str, code: Value| {
            json!({"info":{"taskId":task,"parentToolCallId":"Bash:0","detached":detached,
                "status":status,"exitCode":code}})
        };

        [
            kimi_event(
                seconds,
                json!({"type":"tool.call","uuid":uuid,"toolCallId":"Bash:0","name":"Bash",
                    "args":{"command":task}}),
            ),
            kimi_row("task.started", seconds, info("running", Value::Null)),
            kimi_row("task.terminated", seconds, info("failed", json!(127))),
            kimi_event(
                seconds,
                json!({"type":"tool.result","toolCallId":"Bash:0","result":{
                    "output":"Command failed with exit code: 127.","isError":!detached}}),
            ),
        ]
        .concat()
    };
    let (hose, gate) = (
        "44444444-0a0b-4c0d-8e0f-000000000001",
        "55555555-0a0b-4c0d-8e0f-000000000001",
    );
    let (sprinkler, pump, edit) = (
        "11111111-0a0b-4c0d-8e0f-000000000001",
        "22222222-0a0b-4c0d-8e0f-000000000001",
        "33333333-0a0b-4c0d-8e0f-000000000001",
    );
    let rows = [
        kimi_header("1.5"),
        kimi_row("turn.prompt", 1, json!({"turnId":0})),
        kimi_prompt(1, "Water the trees.", json!({"kind":"user"})),
        background(2, sprinkler, "sprinkler"),
        background(3, pump, "pump"),
        ended(4, "sprinkler", 4),
        ended(5, "pump", 0),
        ended_before_its_result(5, hose, "hose", true),
        ended_before_its_result(5, gate, "gate", false),
        kimi_event(
            6,
            json!({"type":"tool.call","uuid":edit,"toolCallId":"Edit:1","name":"Edit","args":{},
                "display":{"operation":"edit","path":"rows.txt","before":"a\n","after":"a\nb\n"}}),
        ),
        kimi_event(
            6,
            json!({"type":"tool.result","toolCallId":"Edit:1",
                "result":{"output":"Replaced 3 occurrences in rows.txt"}}),
        ),
        kimi_row("prompt.steered", 7, json!({"messageId":"msg_2"})),
        kimi_row("prompt.aborted", 8, json!({"promptId":"msg_2"})),
        kimi_row("turn.ended", 9, json!({"turnId":0,"reason":"completed"})),
    ];

    world.write(&kimi_log(&session, "main"), rows.concat(), 20);
    write_kimi_state(&world, &session, None);
    world.start();

    let id = key("kimi-code", FIXTURE_ID, None);
    let described = |stored: &support::Stored| {
        let rows = &stored.activity.rows;

        rows.iter().any(|row| row["kind"] == "turn")
    };

    world
        .until("the session is described", |state| {
            state.stored.get(&id).is_some_and(described)
        })
        .await;

    let rows = world.stored(&id).activity.rows;
    let last = |key: &str| {
        let row = rows.iter().rev().find(|row| row["key"] == key);

        row.unwrap_or_else(|| panic!("{key} has no activity"))
            .clone()
    };

    assert_eq!(last(sprinkler)["exitCode"], 4);
    assert_eq!(last(sprinkler)["outcome"], "failed");
    assert_eq!(last(pump)["outcome"], "ok");
    for (command, background) in [(hose, json!(true)), (gate, Value::Null)] {
        assert_eq!(last(command)["outcome"], "failed", "{command}");
        assert_eq!(last(command)["exitCode"], 127, "{command}");
        assert_eq!(last(command)["background"], background, "{command}");
    }
    assert_eq!(
        last(edit)["files"],
        json!([{"path":"rows.txt","added":3,"removed":0}])
    );
    assert_eq!(last("msg_2")["outcome"], "cancelled");
}

const OPENCODE: &str = include_str!("fixtures/activity/opencode.sql");
const OPENCODE_DATABASE: &str = ".local/share/opencode/opencode.db";
const OPENCODE_SESSION: &str = "ses_d56ce50b2ffeZANtbP2PZuEaa9";
const OPENCODE_SUBAGENT: &str = "ses_d56ce4ae1ffefoJOfk9ZIwEx2Y";
const OPENCODE_FORK: &str = "ses_d56ce404affe8rwpsFsr8F2rd2";

fn opencode_key(id: &str) -> &'static str {
    match id {
        OPENCODE_SESSION => "ce7e24b0-3087-8b69-abf8-c3f25e1dfece",
        OPENCODE_SUBAGENT => "20d2bf4b-1897-8ee1-87c6-023c599d2778",
        OPENCODE_FORK => "badaf1e4-15c6-88a9-8800-bda1b1bf93fe",
        _ => panic!("{id} has no recorded key"),
    }
}

fn opencode_database(world: &World, path: &str) -> rusqlite::Connection {
    let path = world.path(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.pragma_update(None, "journal_mode", "wal").unwrap();
    db.execute_batch(OPENCODE).unwrap();
    db
}

fn forget_opencode_session(db: &rusqlite::Connection, id: &str) {
    db.execute_batch(&format!(
        "delete from session_part where session_id='{id}';
         delete from session_message where session_id='{id}';
         delete from event_sequence where aggregate_id='{id}';
         delete from session_v2 where id='{id}';"
    ))
    .unwrap();
}

fn milliseconds_now() -> u128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

fn opencode_prompt(session: &str, seq: u64, text: &str) -> String {
    let now = milliseconds_now();

    format!(
        "insert into session_message values('{session}_{seq}','{session}','user',{seq},{now},{now},
           '{}');
         update event_sequence set seq={seq} where aggregate_id='{session}'",
        json!({"time":{"created":now},"text":text})
    )
}

async fn read_opencode_again(world: &World, db: &rusqlite::Connection) {
    for _ in 0..2 {
        let text = format!("Marker {}", milliseconds_now());

        db.execute_batch(&format!(
            "begin;
             insert into session_v2(id,project_id,slug,directory,version,time_created,time_updated)
             values('{text}','orchard','marker','/orchard','2.6.7',1,1);
             insert into event_sequence values('{text}',1,null);
             {};
             commit",
            opencode_prompt(&text, 1, &text)
        ))
        .unwrap();
        world.check_again();
        world
            .until("a later session arrives", |state| {
                state
                    .stored
                    .values()
                    .any(|stored| stored.is_complete() && stored.text.contains(&text))
            })
            .await;
    }
}

#[tokio::test]
async fn opencode_sends_a_session_its_subagent_and_its_fork_and_never_a_credential() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    world.state().takes_activity = true;
    world.state().event_version = Some(2);
    let _db = opencode_database(&world, OPENCODE_DATABASE);
    let log = world.path("agent.log");
    world.start_logging(&log);
    let keys = [OPENCODE_SESSION, OPENCODE_SUBAGENT, OPENCODE_FORK]
        .map(|id| key("opencode", opencode_key(id), None));
    world.until_collected(&keys).await;
    world
        .until("every session is described", |state| {
            keys.iter()
                .all(|key| !state.stored[key].activity.rows.is_empty())
                && state.counts == json!([{"tool":"opencode","found":3,"collected":3}])
        })
        .await;
    let [session, subagent, fork] = keys.map(|key| world.stored(&key));
    let examples: Value = serde_json::from_str(include_str!(
        "../../../packages/protocol/src/domain/history.recorded.json"
    ))
    .unwrap();

    assert_eq!(json!(session.events()), examples["opencode"]);
    assert_eq!(session.origin["folder"], "/home/orchard/orchard-app");
    assert_eq!(session.origin["parent"], Value::Null);
    assert_eq!(session.origin["forkedFrom"], Value::Null);
    assert_eq!(subagent.origin["parent"], opencode_key(OPENCODE_SESSION));
    assert_eq!(fork.origin["parent"], Value::Null);
    assert_eq!(fork.origin["forkedFrom"], opencode_key(OPENCODE_SESSION));
    assert!(bodies(&fork.events()).contains(&"There are three lemon trees."));
    assert_eq!(reported_output(&fork.events()), [7]);

    let turns = |stored: &support::Stored| -> Vec<Value> {
        let rows = stored.activity.rows.iter();

        rows.filter(|row| row["kind"] == "turn")
            .map(|row| row["key"].clone())
            .collect()
    };

    assert_eq!(turns(&fork).len(), 4);
    assert_eq!(turns(&fork)[..3], turns(&session)[..3]);

    let state = world.state();
    let sent = json!([state.batches, state.activity, state.reports, state.limits]).to_string();
    let logged = fs::read_to_string(log).unwrap();

    assert!(sent.contains("Count the lemon trees"));
    assert!(logged.contains("Collecting sessions: 3 found"));
    for text in [sent, logged] {
        assert!(!text.to_lowercase().contains("kumquat"));
        assert!(!text.contains("gate code"));
    }
}

#[tokio::test]
async fn opencode_counts_a_copied_response_as_the_original_when_the_original_no_longer_holds_it() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let db = opencode_database(&world, OPENCODE_DATABASE);
    db.execute_batch(&format!(
        "delete from session_message where session_id='{OPENCODE_SESSION}' and seq>=48"
    ))
    .unwrap();
    world.start();
    let id = key("opencode", opencode_key(OPENCODE_FORK), None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let examples: Value = serde_json::from_str(include_str!(
        "../../../packages/protocol/src/domain/history.recorded.json"
    ))
    .unwrap();
    let responses = |events: &[Value]| -> Vec<Value> {
        events
            .iter()
            .filter(|event| event["kind"] == "usage")
            .map(|event| event["response"].clone())
            .collect()
    };
    let recorded = responses(examples["opencode"].as_array().unwrap());
    let undone = responses(&world.stored(&id).events());

    assert_eq!(undone.len(), 5);
    assert_eq!(undone[..4], recorded[3..7]);

    forget_opencode_session(&db, OPENCODE_SESSION);
    db.execute_batch(&opencode_prompt(OPENCODE_FORK, 100, "And the limes?"))
        .unwrap();
    let mut elsewhere = World::new().await;
    elsewhere.collect(&["opencode"]);
    let copy = elsewhere.path(OPENCODE_DATABASE);
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    db.execute("vacuum into ?1", [copy.to_str().unwrap()])
        .unwrap();
    elsewhere.start();
    elsewhere.until_collected(std::slice::from_ref(&id)).await;
    let deleted = responses(&elsewhere.stored(&id).events());

    assert_eq!(deleted.len(), 8);
    assert_eq!(deleted[..7], recorded[..7]);
}

#[tokio::test]
async fn opencode_waits_for_an_unfinished_step_and_keeps_what_someone_undid() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let db = opencode_database(&world, OPENCODE_DATABASE);
    let id = key("opencode", opencode_key(OPENCODE_SESSION), None);
    let prompt = |seq: u64, text: &str| {
        format!(
            "insert into session_message values('msg_{seq}','{OPENCODE_SESSION}','user',{seq},
             1798134940000,1798134940000,'{}');
             update event_sequence set seq={seq} where aggregate_id='{OPENCODE_SESSION}'",
            json!({"time":{"created":1798134940000_u64},"text":text})
        )
    };
    let has = |text: &'static str| {
        let id = id.clone();
        move |state: &support::State| {
            state
                .stored
                .get(&id)
                .is_some_and(|stored| stored.is_complete() && stored.text.contains(text))
        }
    };
    forget_opencode_session(&db, OPENCODE_SUBAGENT);
    forget_opencode_session(&db, OPENCODE_FORK);
    db.execute_batch(&format!(
        "create table later as select * from session_message where seq>49;
         delete from session_message where seq>49;
         update session_message set data=json_remove(data,'$.time.completed') where seq=49;
         update event_sequence set seq=50;
         update session_v2 set time_updated={}",
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    ))
    .unwrap();
    world.start();
    let change = |sql: &str| {
        db.execute_batch(&format!("begin; {sql}; commit")).unwrap();
        world.check_again();
    };
    world
        .until("the prompt arrives", has("Ask someone to count"))
        .await;
    assert!(!world.stored(&id).text.contains("Count crates"));

    change(
        "update session_message set data=json_set(data,'$.time.completed',1798134936875)
         where seq=49;
         insert into session_message select * from later;
         update event_sequence set seq=125",
    );
    world
        .until("the finished step arrives", has("Water slowly"))
        .await;
    assert!(world.stored(&id).text.contains("Count crates"));

    change("delete from session_message where seq>=48; update event_sequence set seq=126");
    change(&prompt(130, "Count the plums instead"));
    world
        .until("the new prompt arrives", has("Count the plums instead"))
        .await;

    change(&format!(
        "update session_v2 set time_updated=time_created; {}",
        prompt(134, "Then the quinces")
    ));
    world
        .until("a quiet session still grows", has("Then the quinces"))
        .await;

    change(&format!(
        "insert into session_message select id||'_again',session_id,type,135,time_created,
           time_updated,json_remove(data,'$.time.completed') from later where type='assistant'
           order by seq limit 1;
         insert into session_v2(id,project_id,slug,directory,version,time_created,time_updated)
         values('ses_marker','orchard','marker','/orchard','2.6.7',1,1);
         insert into event_sequence values('ses_marker',1,null);
         insert into session_message values('msg_marker','ses_marker','user',1,1,1,'{}');
         {}",
        json!({"time":{"created":1},"text":"Read after the waiting session"}),
        prompt(136, "While it waits")
    ));
    world
        .until_collected(&[key(
            "opencode",
            "48a830bc-d203-8820-a056-f5652a794977",
            None,
        )])
        .await;
    assert!(!world.stored(&id).text.contains("While it waits"));
    change(
        "update session_message set data=json_set(data,'$.time.completed',1798134941000)
         where seq=135; update event_sequence set seq=140",
    );
    world
        .until("the approved step arrives", has("While it waits"))
        .await;

    let stored = world.stored(&id);
    assert!(stored.text.contains("Water slowly") && stored.text.contains("plums instead"));
    assert_eq!(reported_output(&stored.events()).last(), Some(&&json!(12)));
    let starts = |state: &support::State| {
        state
            .batches
            .iter()
            .filter(|batch| {
                batch["_tag"] == "Start" && batch["session"] == opencode_key(OPENCODE_SESSION)
            })
            .count()
    };
    assert_eq!(starts(&world.state()), 1);
}

#[tokio::test]
async fn opencode_carries_on_after_an_undo_removes_a_row_it_never_sent() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let db = opencode_database(&world, OPENCODE_DATABASE);
    let id = key("opencode", opencode_key(OPENCODE_SESSION), None);
    db.execute_batch(&format!(
        "update session_v2 set time_updated={}",
        milliseconds_now()
    ))
    .unwrap();
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    db.execute_batch(&format!(
        "begin;
         insert into session_message select 'msg_switched',session_id,type,127,{0},{0},data
           from session_message where session_id='{OPENCODE_SESSION}' and type='model-switched'
           limit 1;
         update event_sequence set seq=127 where aggregate_id='{OPENCODE_SESSION}';
         commit",
        milliseconds_now()
    ))
    .unwrap();
    read_opencode_again(&world, &db).await;
    db.execute_batch(&format!(
        "begin;
         delete from session_message where session_id='{OPENCODE_SESSION}' and seq>=114;
         {};
         commit",
        opencode_prompt(OPENCODE_SESSION, 130, "Count the plums instead")
    ))
    .unwrap();
    read_opencode_again(&world, &db).await;

    let stored = world.stored(&id);
    assert!(stored.text.contains("Water slowly"));
    assert!(stored.text.contains("Count the plums instead"));
}

async fn choose_opencode_folder(world: &World, verb: &str) {
    let chosen = world
        .command(&["agent", verb, "sessions", "/home/orchard/orchard-app"])
        .status()
        .await;

    assert!(chosen.unwrap().success());
}

#[tokio::test]
async fn opencode_keeps_undone_messages_after_its_folder_was_private_for_a_while() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let db = opencode_database(&world, OPENCODE_DATABASE);
    let id = key("opencode", opencode_key(OPENCODE_SESSION), None);
    db.execute_batch(&format!(
        "update session_v2 set time_updated={}",
        milliseconds_now()
    ))
    .unwrap();
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    db.execute_batch(&format!(
        "begin;
         delete from session_message where session_id='{OPENCODE_SESSION}' and seq>=114;
         {};
         commit",
        opencode_prompt(OPENCODE_SESSION, 130, "Count the plums instead")
    ))
    .unwrap();
    read_opencode_again(&world, &db).await;

    choose_opencode_folder(&world, "deny").await;
    read_opencode_again(&world, &db).await;
    db.execute_batch(&opencode_prompt(OPENCODE_SESSION, 131, "Then the quinces"))
        .unwrap();
    choose_opencode_folder(&world, "allow").await;
    world.check_again();
    world
        .until("the session is collected again", |state| {
            state.stored[&id].text.contains("Then the quinces")
        })
        .await;

    assert!(world.stored(&id).text.contains("Water slowly"));
}

#[tokio::test]
async fn opencode_reads_an_older_copy_of_its_database_from_the_start() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let db = opencode_database(&world, OPENCODE_DATABASE);
    let id = key("opencode", opencode_key(OPENCODE_SESSION), None);
    db.execute_batch(&format!(
        "update session_v2 set time_updated={}",
        milliseconds_now()
    ))
    .unwrap();
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;

    db.execute_batch(&format!(
        "begin;
         delete from session_message where session_id='{OPENCODE_SESSION}' and seq>80;
         update event_sequence set seq=80 where aggregate_id='{OPENCODE_SESSION}';
         commit"
    ))
    .unwrap();
    read_opencode_again(&world, &db).await;
    db.execute_batch(&opencode_prompt(OPENCODE_SESSION, 90, "Restored prompt 90"))
        .unwrap();
    read_opencode_again(&world, &db).await;
    let prompts: Vec<String> = (130..210)
        .map(|seq| opencode_prompt(OPENCODE_SESSION, seq, &format!("Restored prompt {seq}")))
        .collect();
    db.execute_batch(&format!("begin; {}; commit", prompts.join(";")))
        .unwrap();
    read_opencode_again(&world, &db).await;

    let stored = world.stored(&id);
    assert!(stored.text.contains("Restored prompt 90"));
    assert!(stored.text.contains("Restored prompt 209"));
}

#[tokio::test]
async fn opencode_reads_sessions_imported_from_version_1_beside_one_without_messages() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    world.state().takes_activity = true;
    let db = opencode_database(&world, OPENCODE_DATABASE);
    db.execute_batch(
        "update session_message set data=json_remove(data,'$.time.streamed');
         update session_part set data=json_remove(data,'$.time.ran');
         insert into session_v2(id,project_id,slug,directory,version,time_created,time_updated)
         values('empty','orchard','empty','/orchard','1.19.6',1,1);
         insert into event_sequence values('empty',-1,null);",
    )
    .unwrap();
    world.start();
    let id = key("opencode", opencode_key(OPENCODE_SESSION), None);
    world.until_collected(std::slice::from_ref(&id)).await;
    world
        .until("the tools are described", |state| {
            !state.stored[&id].activity.rows.is_empty()
        })
        .await;
    let stored = world.stored(&id);
    let events = stored.events();
    let call = events
        .iter()
        .find(|event| event["kind"] == "call" && event["call"] == "call_2_1")
        .unwrap();
    let tool = stored
        .activity
        .rows
        .iter()
        .find(|row| row["kind"] == "tool" && row["key"] == "call_2_1")
        .unwrap();

    assert_eq!(call["at"], "2026-12-24T17:55:36.489Z");
    assert_eq!(tool["at"], "2026-12-24T17:55:36.489Z");
    assert_eq!(tool["until"], "2026-12-24T17:55:36.632Z");
}

#[tokio::test]
async fn opencode_reads_its_configured_database_and_skips_a_layout_it_does_not_know() {
    let mut world = World::new().await;
    world.collect(&["opencode"]);
    let unknown = opencode_database(&world, OPENCODE_DATABASE);
    unknown
        .execute_batch("alter table event_sequence rename column seq to revision")
        .unwrap();
    let inline = opencode_database(&world, ".local/share/opencode/orchard.db");
    inline
        .execute_batch(
            "update session_message set data=json_set(data,'$.content',json((
               select json_group_array(json(p.data) order by p.ordinal) from session_part p
               where p.message_id=session_message.id))) where type='assistant';
             update session_message set data=json_set(data,'$.model.providerID','claude-agent')
             where session_id='ses_d56ce4ae1ffefoJOfk9ZIwEx2Y' and type='assistant';
             drop table session_part;",
        )
        .unwrap();
    world.start_with("OPENCODE_DB", "orchard.db");
    let keys =
        [OPENCODE_SESSION, OPENCODE_SUBAGENT].map(|id| key("opencode", opencode_key(id), None));
    world.until_collected(&keys).await;
    let [session, through_claude_code] = keys.map(|key| world.stored(&key));
    let events = through_claude_code.events();

    assert!(session.text.contains("I'll check both plots."));
    assert!(session.text.contains("call_3_0"));
    assert!(!session.text.contains("gate code"));
    assert!(bodies(&events).contains(&"Nine crates."));
    assert_eq!(events[2]["model"], "claude-agent/claude-opus-5-5");
    assert!(reported_output(&events).is_empty());
}

const GROK: &str = include_str!("fixtures/grok-build.jsonl");
const GROK_INDEX: &str = include_str!("fixtures/grok-build.sql");

fn grok_database(world: &World, root: &str) -> rusqlite::Connection {
    let path = world.path(&format!("{root}/sdk-agent-store/local/index.db"));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(GROK_INDEX).unwrap();
    db
}

#[tokio::test]
async fn grok_collects_a_late_commit_and_a_replaced_transcript_beside_an_unreadable_store() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let transcript = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&transcript, GROK, 10);
    world.write(
        &format!("{root}/sdk-agent-store/other/index.db"),
        "not a database",
        1,
    );
    let copy = ".cursor/projects/newer";
    let unfinished = grok_database(&world, copy);
    unfinished
        .execute_batch("update runs set usage_json=null, finished_at=null,result=null;")
        .unwrap();
    world.write(
        &format!("{copy}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl"),
        GROK,
        1,
    );
    let db = grok_database(&world, root);
    db.execute_batch(
        "update runs set finished_at=null,usage_json=null,result=null; begin immediate;",
    )
    .unwrap();
    world.start();
    let id = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    world
        .until("initial Grok report", |state| {
            state.counts[0]["collected"] == 1
        })
        .await;
    let first = world.stored(&id);
    assert_eq!(first.origin["folder"], "/orchard");
    let events = first.events();
    assert_eq!(events[0]["sourceTitle"], "Lemon harvest");
    assert_eq!(events[0]["at"], "2026-06-03T10:00:00.000Z");
    assert_eq!(events[2]["body"], "Count the lemons.");
    assert!(events[2]["at"].is_null());
    assert_eq!(events[4]["name"], "read");
    assert!(events[4]["body"].as_str().unwrap().contains("lemons.txt"));
    assert!(
        !serde_json::to_string(&events)
            .unwrap()
            .contains("invented-marker")
    );
    assert!(
        !first.text.contains("Checking the orchard.")
            && !first.text.contains("There are 17 lemons.")
    );
    assert!(events[1]["response"]["uncached"].is_null());
    let counts = json!({"inputTokens":180,"cacheReadTokens":80,"cacheWriteTokens":0,"outputTokens":20,"reasoningTokens":7,"totalTokens":200});
    db.execute(
        "update runs set result='There are 17 lemons.',usage_json=?1,finished_at='2026-06-03T10:01:00.000Z'",
        [counts.to_string()],
    )
    .unwrap();
    db.execute_batch(
        r#"create table run_events(run_id text, seq integer, payload_json text, created_at text);
        insert into run_events values('run-1',1,'{"message":{
            "type":"tool_call","call_id":"call-1","name":"read","args":{"path":"lemons.txt"},
            "result":{"status":"success","value":{"content":"17 lemons"}}
        }}','2026-06-03T10:00:10.000Z');"#,
    )
    .unwrap();
    db.execute_batch("commit").unwrap();
    world.check_again();
    world
        .until("the committed run is checked", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 1
        })
        .await;
    let updated = world.stored(&id).events();
    let examples: Value = serde_json::from_str(include_str!(
        "../../../packages/protocol/src/domain/history.recorded.json"
    ))
    .unwrap();
    assert_eq!(json!(updated), examples["grok-build"]);

    for project in [root, copy] {
        let file = format!("{project}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
        world.write("replacement", GROK.repeat(2), 1);
        fs::rename(world.path("replacement"), world.path(&file)).unwrap();
    }
    world.check_again();
    world
        .until("the replaced transcript is checked", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 2
        })
        .await;
    let replaced = world.stored(&id).events();
    assert_eq!(replaced.iter().filter(|e| e["kind"] == "user").count(), 2);
    assert_eq!(replaced[1]["response"]["uncached"], 100);
}

#[tokio::test]
async fn grok_keeps_turns_in_order_and_leaves_missing_or_inconsistent_usage_unknown() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let dir = format!("{root}/agent-transcripts/agent-{ONE}");
    let db = grok_database(&world, root);
    db.execute_batch(&format!(r#"
        update agents set name='password=private-title-1', workspace_ref='/orchard/token=private-folder-1';
        insert into runs values('agent-{ONE}','run-3',3,'unknown','2026-06-03T11:00:00.000Z',null,
        '{{"inputTokens":20,"cacheReadTokens":80,"cacheWriteTokens":0,"outputTokens":2,"totalTokens":22}}',null);
        insert into runs values('agent-{ONE}','run-2',2,'grok-4.7','2026-06-03T10:30:00.000Z',null,
        '{{"inputTokens":20,"cacheReadTokens":80,"cacheWriteTokens":0,"outputTokens":2,"totalTokens":102}}',null);
    "#)).unwrap();
    world.write(
        &format!("{dir}/agent-{ONE}.jsonl"),
        GROK.repeat(3) + GROK.lines().next().unwrap() + "\n",
        10,
    );
    world.write(&format!("{dir}/subagents/picker.jsonl"), GROK, 10);
    world.write(
        &format!(".cursor/projects/copy/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl"),
        GROK,
        1,
    );
    world.write(
        &format!("{root}/agent-transcripts/agent-{TWO}/agent-{TWO}.jsonl"),
        GROK,
        5,
    );
    world.start();

    let id = key("grok-build", ONE, None);
    let child = key("grok-build", ONE, Some("picker"));
    let orphan = key("grok-build", TWO, None);
    world
        .until_collected(&[id.clone(), child.clone(), orphan.clone()])
        .await;
    let stored = world.stored(&id);
    assert!(stored.origin["folder"].is_null());
    assert!(!stored.text.contains("private-"));
    let events = stored.events();
    let reports: Vec<_> = events.iter().filter(|e| e["kind"] == "usage").collect();
    assert_eq!(reports.len(), 3);
    let before_prompts = events.iter().take_while(|row| row["kind"] != "user");
    assert_eq!(
        before_prompts.filter(|row| row["kind"] == "usage").count(),
        3
    );
    assert!(events.iter().all(|event| event["turn"].is_null()));
    assert_eq!(reports[1]["response"]["uncached"], 20);
    assert_eq!(reports[1]["response"]["cached"], 80);
    assert!(reports[1]["response"]["reasoning"].is_null());
    assert!(reports[2]["response"]["uncached"].is_null());
    assert_eq!(world.stored(&child).origin["parent"], ONE);
    for key in [child, orphan] {
        let transcript = world.stored(&key).events();
        assert_eq!(transcript.len(), 6);
        assert_eq!(
            transcript.iter().filter(|row| row["kind"] == "gap").count(),
            2
        );
        assert!(
            transcript
                .iter()
                .all(|event| event["at"].is_null() && event["kind"] != "usage")
        );
    }
}

#[tokio::test]
async fn grok_resuming_in_a_new_folder_keeps_completed_runs_from_both_copies() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let original = ".cursor/projects/orchard";
    let copy = ".cursor/projects/copy";
    let path = format!("agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&format!("{original}/{path}"), GROK, 10);
    let _first = grok_database(&world, original);
    world.start();
    let key = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&key)).await;
    let db = grok_database(&world, copy);
    db.execute_batch("update runs set usage_json=null,finished_at=null;
        insert into runs select agent_id,'run-2',2,model,'2026-06-04T10:00:00.000Z',null,
        '{\"inputTokens\":20,\"cacheReadTokens\":80,\"cacheWriteTokens\":0,\"outputTokens\":2,\"totalTokens\":102}',null from runs;").unwrap();
    world.write(&format!("{copy}/{path}"), GROK.repeat(2), 1);
    world.check_again();
    world
        .until("the second turn is collected", |state| {
            state
                .stored
                .get(&key)
                .is_some_and(|s| s.is_complete() && s.text.contains("run-2"))
        })
        .await;
    let events = world.stored(&key).events();
    let reports: Vec<_> = events.iter().filter(|e| e["kind"] == "usage").collect();
    assert_eq!(reports.len(), 2);
    assert_eq!(reports[0]["response"]["uncached"], 100);
    assert_eq!(reports[0]["at"], "2026-06-03T10:01:00.000Z");
    assert_eq!(reports[1]["response"]["uncached"], 20);
    assert_eq!(events.iter().filter(|e| e["kind"] == "user").count(), 2);
}

#[tokio::test]
async fn grok_keeps_the_uploaded_run_until_its_index_becomes_readable_again() {
    grok_temporarily_unreadable("sdk-agent-store/local").await;
}

#[tokio::test]
async fn grok_keeps_the_uploaded_run_when_only_an_unindexed_copy_remains_readable() {
    grok_temporarily_unreadable("agent-transcripts").await;
}

#[tokio::test]
async fn grok_keeps_usage_when_its_index_disappears() {
    grok_temporarily_unreadable("sdk-agent-store/local/index.db").await;
}

#[tokio::test]
async fn grok_filters_standalone_keys_and_takes_its_answer_from_the_index() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let path = format!(".cursor/projects/orchard/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    let db = grok_database(&world, ".cursor/projects/orchard");
    let key_text = format!("xai-{}", "example".repeat(9));
    let answer = format!("There are 17 lemons.\n\n{key_text}");
    let transcript = GROK
        .replace(
            "Count the lemons.",
            &format!("Count the lemons.\\n{key_text}"),
        )
        .replace("There are 17 lemons.", &answer.replace('\n', "\\n"));
    db.execute(
        "update runs set result=?1",
        [format!("\nThere are 17 lemons.\n\n\n{key_text} ")],
    )
    .unwrap();
    world.write(&path, transcript, 1);
    world.start();
    let id = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let stored = world.stored(&id);
    assert!(!stored.text.contains("xai-"));
    assert!(!stored.text.contains("Internal notes"));
    assert!(stored.text.contains("Count the lemons."));
    assert!(stored.text.contains("lemons.txt"));
    assert!(stored.text.contains("There are 17 lemons."));
    db.execute_batch("update runs set result='Unmatched summary'")
        .unwrap();
    world.check_again();
    world
        .until("only the result changed", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 1
        })
        .await;
    let changed = world.stored(&id);
    let events = changed.events();
    let answer = events.last().unwrap();
    assert_eq!(answer["kind"], "assistant");
    assert_eq!(answer["body"], "Unmatched summary");
    assert_eq!(answer["at"], "2026-06-03T10:01:00.000Z");
    assert!(!changed.text.contains("There are 17 lemons."));
    assert!(!changed.text.contains("Internal notes"));
}

#[tokio::test]
async fn grok_shows_what_each_call_returned_and_keeps_it_when_the_index_forgets() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let path = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    let calls = [
        (
            json!({"command":"count"}),
            Some(json!({"stdout":"17 lemons","stderr":"","exitCode":0})),
        ),
        (
            json!({"command":"count"}),
            Some(json!({"stdout":"","stderr":"no TOKEN=hunter2","exitCode":3})),
        ),
        (
            json!({"path":"/orchard/lemons.txt"}),
            Some(json!({"content":"Eureka","fileSize":6,"totalLines":1})),
        ),
        (
            json!({"globPattern":"*.txt"}),
            Some(json!({"files":["lemons.txt","limes.txt"],"totalFiles":2})),
        ),
        (json!({"pattern":"lime"}), None),
        (
            json!({"command":"water"}),
            Some(json!({"backgroundShellId":"hose"})),
        ),
    ];
    let name = |arguments: &Value| {
        if arguments["path"].is_string() {
            "read"
        } else {
            "shell"
        }
    };
    let blocks: Vec<Value> = calls
        .iter()
        .map(|(arguments, _)| json!({"type":"tool_use","name":name(arguments),"input":arguments}))
        .collect();
    let row = json!({"role":"assistant","message":{"content":blocks}});
    let db = grok_database(&world, root);
    db.execute_batch(
        "create table run_events(run_id text, seq integer, payload_json text, created_at text)",
    )
    .unwrap();
    for (seq, (arguments, value)) in (0_i64..).zip(&calls) {
        let mut message = json!({
            "type":"tool_call","call_id":format!("call-{seq}"),"name":name(arguments),"args":arguments
        });
        if let Some(value) = value {
            message["result"] = json!({"status":"success","value":value});
        }
        db.execute(
            "insert into run_events values('run-1',?1,?2,'2026-06-03T10:00:10.000Z')",
            rusqlite::params![seq, json!({"message":message}).to_string()],
        )
        .unwrap();
    }
    db.execute(
        "insert into run_events values('run-1',9,?1,'2026-06-03T10:00:10.000Z')",
        [json!([{"type":"tool_call"}]).to_string()],
    )
    .unwrap();
    world.write(&path, format!("{GROK}{row}\n"), 1);
    world.start();
    let id = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;

    let collected = world.stored(&id);
    let events = collected.events();
    let results: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "result")
        .map(|event| {
            (
                event["call"].as_str().unwrap(),
                event["body"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        results,
        [
            ("grok:3", "17 lemons"),
            ("grok:4", "Exit code 3\nno TOKEN=[redacted]"),
            ("grok:5", "[omitted]"),
            ("grok:6", "lemons.txt\nlimes.txt"),
            ("grok:8", "[omitted]"),
        ]
    );

    db.execute_batch(&format!(
        "delete from run_events;
        insert into runs values('agent-{ONE}','run-2',2,'grok-4.7',null,null,null,null);
        insert into run_events values('run-2',30,'{{}}','2026-06-03T10:30:00.000Z');"
    ))
    .unwrap();
    append(
        &world,
        &path,
        &"{\"role\":\"user\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Thanks\"}]}}\n"
            .repeat(calls.len()),
    );
    world.state().counts = Value::Null;
    world.check_again();
    world
        .until("the changed session is checked", |state| {
            state.counts[0]["collected"] == 0
        })
        .await;
    assert_eq!(world.stored(&id).position(), collected.position());
}

async fn grok_forgets_during_an_upload(
    rewrite: impl Fn(&str, &str, &str) -> String,
    forget: &str,
    hub_discards_it: bool,
) {
    let mut world = World::new().await;
    world.collect(&["grok-build", "codex"]);
    let root = ".cursor/projects/orchard";
    let path = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    let db = grok_database(&world, root);
    db.execute_batch(
        "create table run_events(run_id text, seq integer, payload_json text, created_at text)",
    )
    .unwrap();
    let record = |seq: i64, printed: &str| {
        db.execute(
            "insert into run_events values('run-1',?1,?2,'2026-06-03T10:00:10.000Z')",
            rusqlite::params![
                seq,
                json!({"message":{
                    "type":"tool_call","call_id":format!("call-{seq}"),"name":"shell",
                    "args":{"command":"count"},"result":{"status":"success","value":{
                        "stdout":printed,"stderr":"","exitCode":0
                    }}
                }})
                .to_string()
            ],
        )
        .unwrap();
    };
    let call = json!({"role":"assistant","message":{"content":[
        {"type":"tool_use","name":"shell","input":{"command":"count"}}
    ]}});
    let asked = json!({"role":"user","message":{"content":[
        {"type":"text","text":"mango ".repeat(3000)}
    ]}});
    let first = format!("{GROK}{call}\n");
    record(0, "17 lemons");
    world.write(&path, &first, 1);
    world.start();
    let id = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    let collected = world.stored(&id);
    assert!(collected.text.contains("17 lemons"));

    {
        let mut state = world.state();
        state.batches.clear();
        state.batch_answers.extend([
            None,
            Some(Answer::Reply(json!({"_tag":"Unavailable"}))),
            Some(Answer::Reply(json!({"_tag":"Unavailable"}))),
        ]);
    }
    record(1, "9 limes");
    let answered = format!("{call}\n");
    let asked = format!("{asked}\n").repeat(20);
    world.write(&path, rewrite(&first, &answered, &asked), 0);
    world.check_again();
    world
        .until("part of the upload is stored", |state| {
            state.batches.len() == 2
        })
        .await;
    db.execute_batch(forget).unwrap();
    assert!(!world.stored(&id).is_complete());
    if hub_discards_it {
        world.state().stored.insert(id.clone(), collected);
    }
    let kept = world.stored(&id).position();
    world.write(
        &format!(".codex/sessions/{}", codex_name(TWO)),
        codex(TWO),
        1,
    );
    world.check_again();
    world.until_collected(&[key("codex", TWO, None)]).await;
    assert_eq!(world.stored(&id).position(), kept);
}

fn asked_in_front(first: &str, answered: &str, asked: &str) -> String {
    format!("{asked}{first}{answered}")
}

fn asked_at_the_end(first: &str, answered: &str, asked: &str) -> String {
    format!("{first}{answered}{asked}")
}

#[tokio::test]
async fn grok_keeps_its_results_when_the_hub_discards_half_a_replacement() {
    grok_forgets_during_an_upload(asked_in_front, "delete from run_events", true).await;
}

#[tokio::test]
async fn grok_does_not_finish_a_replacement_that_lost_its_results() {
    grok_forgets_during_an_upload(asked_in_front, "delete from run_events", false).await;
}

#[tokio::test]
async fn grok_keeps_a_result_that_arrived_before_the_rest_of_its_session() {
    grok_forgets_during_an_upload(
        asked_at_the_end,
        "delete from run_events where seq=1",
        false,
    )
    .await;
}

#[tokio::test]
async fn grok_is_collected_when_its_index_records_calls_in_another_shape() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let db = grok_database(&world, root);
    db.execute_batch("create table run_events(run_id text, call text)")
        .unwrap();
    world.write(
        &format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl"),
        GROK,
        1,
    );
    world.start();
    let id = key("grok-build", ONE, None);
    world.until_collected(std::slice::from_ref(&id)).await;
    assert!(world.stored(&id).text.contains("Count the lemons."));
}

#[tokio::test]
async fn grok_replaces_a_child_transcript_when_parent_counts_disappear() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let child = format!("{root}/agent-transcripts/agent-{ONE}/subagents/picker.jsonl");
    let db = grok_database(&world, root);
    world.write(&child, GROK, 10);
    world.start();
    let id = key("grok-build", ONE, Some("picker"));
    world.until_collected(std::slice::from_ref(&id)).await;
    world
        .until("first scan", |state| state.counts[0]["collected"] == 1)
        .await;
    db.execute_batch("update runs set usage_json=null").unwrap();
    world.write(
        &child,
        GROK.repeat(2)
            .replace("Count the lemons.", "Count the ripe lemons."),
        1,
    );
    world.check_again();
    world
        .until("the rewritten child is checked", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 1
        })
        .await;
    let updated = world.stored(&id);
    assert!(updated.text.contains("Count the ripe lemons."));
    assert_eq!(updated.origin["folder"], "/orchard");
    assert!(updated.events().iter().all(|e| e["kind"] != "usage"));
}

async fn grok_temporarily_unreadable(source: &str) {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let path = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&path, GROK, 10);
    let _db = grok_database(&world, root);
    let copy = format!(".cursor/projects/copy/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&copy, GROK, 5);
    world.start();
    let id = key("grok-build", ONE, None);
    world
        .until("the run is collected", |state| {
            state.counts[0]["collected"] == 1
        })
        .await;
    let store = world.path(&format!("{root}/{source}"));
    let missing_index = store.is_file();
    let copy_db;
    if missing_index {
        copy_db = grok_database(&world, ".cursor/projects/copy");
        copy_db
            .execute_batch("update runs set usage_json=null")
            .unwrap();
        fs::rename(&store, world.path("offline")).unwrap();
    } else {
        fs::set_permissions(&store, fs::Permissions::from_mode(0o000)).unwrap();
    }
    append(&world, &copy, GROK);
    world.check_again();
    world
        .until("the extended transcript is checked", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 1
        })
        .await;
    if missing_index {
        fs::rename(world.path("offline"), &store).unwrap();
    } else {
        fs::set_permissions(&store, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let saved = world.stored(&id);
    assert_eq!(saved.origin["folder"], "/orchard");
    assert_eq!(saved.events()[0]["sourceTitle"], "Lemon harvest");
    assert_eq!(saved.events()[1]["response"]["uncached"], 100);
    world.check_again();
    world
        .until("collection catches up", |state| {
            state.counts[0]["collected"] == 1
        })
        .await;
    assert_eq!(
        world
            .stored(&id)
            .events()
            .iter()
            .filter(|e| e["kind"] == "user")
            .count(),
        2
    );
}

#[tokio::test]
async fn grok_replaced_copy_does_not_override_newer_contributor() {
    let mut world = World::new().await;
    world.collect(&["grok-build"]);
    let root = ".cursor/projects/orchard";
    let path = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    let copy = format!(".cursor/projects/copy/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&path, GROK, 10);
    world.write(&copy, GROK, 5);
    world.start();
    let id = key("grok-build", ONE, None);
    world
        .until("first scan", |state| state.counts[0]["collected"] == 1)
        .await;
    fs::set_permissions(world.path(&copy), fs::Permissions::from_mode(0o000)).unwrap();
    let _db = grok_database(&world, root);
    world.check_again();
    world
        .until("index is uploaded", |state| state.batches.len() > 1)
        .await;
    assert_eq!(world.stored(&id).events()[1]["response"]["uncached"], 100);
    fs::set_permissions(
        world.path(&format!("{root}/sdk-agent-store/local")),
        fs::Permissions::from_mode(0o000),
    )
    .unwrap();
    world.write("replacement", GROK.repeat(2), 1);
    fs::rename(world.path("replacement"), world.path(&copy)).unwrap();
    world.check_again();
    world
        .until("new copy checked", |state| {
            state.counts[0]["collected"] == 0 || state.batches.len() > 2
        })
        .await;
    fs::set_permissions(
        world.path(&format!("{root}/sdk-agent-store/local")),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    assert_eq!(world.stored(&id).origin["folder"], "/orchard");
}

#[tokio::test]
async fn grok_reenable_with_inaccessible_neighbour() {
    let mut world = World::new().await;
    world.collect(&["grok-build", "codex"]);
    let root = ".cursor/projects/orchard";
    let path = format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl");
    world.write(&path, GROK, 10);
    let _db = grok_database(&world, root);
    let other = world.path(".cursor/projects/unrelated/agent-transcripts");
    fs::create_dir_all(&other).unwrap();
    fs::set_permissions(&other, fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    let id = key("grok-build", ONE, None);
    world
        .until("first scan", |state| {
            state
                .counts
                .as_array()
                .is_some_and(|v| v.iter().any(|n| n["collected"] == 1))
        })
        .await;
    world.collect(&["codex"]);
    world
        .until("only codex", |state| {
            state
                .counts
                .as_array()
                .is_some_and(|v| v.len() == 1 && v[0]["tool"] == "codex")
        })
        .await;
    append(&world, &path, GROK);
    world.collect(&["grok-build", "codex"]);
    world
        .until("restored", |state| {
            state.counts.as_array().is_some_and(|v| v.len() == 2) || state.batches.len() > 1
        })
        .await;
    fs::set_permissions(&other, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        world
            .stored(&id)
            .events()
            .iter()
            .filter(|e| e["kind"] == "user")
            .count(),
        2
    );
}

async fn world_with_grok_session() -> World {
    let world = World::new().await;
    let root = ".cursor/projects/orchard";

    world.collect(&["grok-build"]);
    world.write(
        &format!("{root}/agent-transcripts/agent-{ONE}/agent-{ONE}.jsonl"),
        GROK,
        1,
    );
    grok_database(&world, root);
    world.program("grok", "#!/bin/sh\ncat \"$HOME/answers/$1.json\"\n");
    world
}

fn read_first_home() -> Answer {
    Answer::Reply(json!({"_tag": "Read", "home": 0}))
}

const GROK_SIGNED_IN: &str =
    r#"{"isAuthenticated": true, "userInfo": {"userId": 7, "email": "robin@example.test"}}"#;

const GROK_USAGE: &str = r#"{
  "status": "ok",
  "plan": "Heron",
  "period": "weekly",
  "usedPercent": 40,
  "resetsAt": null,
  "partialFailure": null
}"#;

#[tokio::test]
async fn a_signed_in_grok_reports_its_limit_without_the_email_address() {
    let mut world = world_with_grok_session().await;
    let signed_in = |state: &support::State| {
        state
            .limits
            .as_ref()
            .is_some_and(|limits| limits["homes"][0]["_tag"] == "Read")
    };

    world.write("answers/whoami.json", GROK_SIGNED_IN, 0);
    world.write("answers/usage.json", GROK_USAGE, 0);
    world.state().limits_answers.push_back(read_first_home());
    world.start();
    world.until("the limit is reported", signed_in).await;

    let limits = world.state().limits.clone().unwrap();
    let reading = &limits["homes"][0];

    assert_eq!(reading["home"], json!(world.path(".grok")));
    assert_eq!(reading["windows"][0]["usedPercent"], 40.0);
    assert_eq!(reading["account"].as_str().unwrap().len(), 64);
    assert!(!limits.to_string().contains("robin"));
}

const T3_CODE_WITH_ANTIGRAVITY: &str = r#"#!/bin/sh
[ "$*" = "usage limits" ] || exit 9
echo '{"accounts": [
  {"driver": "claudeAgent", "email": "wren@example.test", "limits": {"windows": []}},
  {"driver": "antigravity", "email": "robin@example.test", "plan": "Heron", "limits": {
    "checkedAt": "2026-06-01T08:00:00.000Z",
    "windows": [{"kind": "weekly", "label": "Weekly", "usedPercent": 40, "windowDurationMins": 10080}]
  }}
]}'
"#;

async fn world_with_antigravity(programs: &[(&str, &str)]) -> World {
    let mut world = World::new().await;

    world.collect(&["antigravity"]);
    world.state().configuration["limitTools"] = json!(["antigravity"]);
    world.state().limits_answers.push_back(read_first_home());

    for (name, script) in programs {
        world.program(name, script);
    }

    let only_these_programs = format!("{}:/usr/bin:/bin", world.text_path("bin"));

    world.start_with("PATH", &only_these_programs);
    world
}

#[tokio::test]
async fn antigravity_limits_come_from_t3_code_with_the_time_it_checked_them() {
    let world = world_with_antigravity(&[
        ("t3", T3_CODE_WITH_ANTIGRAVITY),
        ("agy", "#!/bin/sh\ntouch \"$HOME/agy-ran\"\n"),
    ])
    .await;

    world
        .until("the limit is reported", |state| {
            state
                .limits
                .as_ref()
                .is_some_and(|limits| limits["homes"][0]["_tag"] == "Read")
        })
        .await;

    let limits = world.state().limits.clone().unwrap();
    let homes = limits["homes"].as_array().unwrap();

    assert_eq!(homes.len(), 1);
    assert_eq!(homes[0]["tool"], "antigravity");
    assert_eq!(homes[0]["checkedAt"], "2026-06-01T08:00:00.000Z");
    assert_eq!(homes[0]["windows"][0]["usedPercent"], 40.0);
    assert!(!limits.to_string().contains("robin"));
    assert!(!world.path("agy-ran").exists());
}

#[tokio::test]
async fn stopping_the_agent_lets_t3_code_sign_out_of_a_limits_read() {
    let mut world = world_with_antigravity(&[
        (
            "t3",
            "#!/bin/sh\ntrap 'touch \"$HOME/signed-out\"; exit 143' TERM\ntouch \"$HOME/started\"\nwhile :; do sleep 0.02; done\n",
        ),
        ("agy", "#!/bin/sh\n"),
    ])
    .await;
    let started = world.path("started");

    tokio::time::timeout(Duration::from_secs(20), async {
        while !started.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("t3 starts");
    world.stop_as_a_service_does().await;

    assert!(world.path("signed-out").exists());
}

#[tokio::test]
async fn antigravity_has_no_limits_to_report_unless_t3_code_and_agy_are_both_installed() {
    for programs in [
        [("t3", "#!/bin/sh\ntouch \"$HOME/ran\"\n")],
        [("agy", "#!/bin/sh\ntouch \"$HOME/ran\"\n")],
    ] {
        let world = world_with_antigravity(&programs).await;

        world
            .until("limits are reported", |state| state.limits.is_some())
            .await;
        assert_eq!(world.state().limits.as_ref().unwrap()["homes"], json!([]));
        assert!(!world.path("ran").exists());
    }
}

#[tokio::test]
async fn a_signed_out_grok_has_no_limit_and_is_not_asked_for_one() {
    let mut world = world_with_grok_session().await;

    world.write("answers/whoami.json", r#"{"isAuthenticated": false}"#, 0);
    world.write("answers/usage.json", GROK_USAGE, 0);
    world.state().limits_answers.push_back(read_first_home());
    world.start();
    world
        .until("grok has no limits", |state| {
            state
                .limits
                .as_ref()
                .is_some_and(|limits| limits["homes"][0]["_tag"] == "NoLimits")
        })
        .await;
}

#[tokio::test]
async fn a_refresh_reads_the_limit_without_waiting_for_the_next_check() {
    let mut world = world_with_grok_session().await;
    let reports = |state: &support::State| {
        let tags = state.requests.iter();

        tags.filter(|tag| *tag == "ReportLimits").count()
    };

    world.write("answers/whoami.json", GROK_SIGNED_IN, 0);
    world.write("answers/usage.json", GROK_USAGE, 0);
    world.state().limits_answers.extend([
        Answer::Reply(json!({"_tag": "Wait", "seconds": 600})),
        read_first_home(),
    ]);
    world.start();
    world
        .until("the agent is told to wait", |state| reports(state) == 1)
        .await;

    world.refresh_limits();
    world
        .until("the limit is reported", |state| reports(state) == 3)
        .await;

    assert_eq!(
        world.state().limits.as_ref().unwrap()["homes"][0]["_tag"],
        "Read"
    );
}

#[tokio::test]
async fn a_program_that_keeps_failing_is_logged_once_even_after_reconnecting() {
    let world = world_with_grok_session().await;
    let answers = [
        read_first_home(),
        read_first_home(),
        Answer::Drop,
        read_first_home(),
    ];
    let reports = answers.len();

    world.state().limits_answers.extend(answers);

    let log = world.path("agent.log");
    let _agent = world
        .command(&["agent", "run"])
        .stderr(fs::File::create(&log).unwrap())
        .stdout(fs::File::options().append(true).open(&log).unwrap())
        .spawn()
        .unwrap();

    world
        .until("every read has failed", |state| {
            let asked = state.requests.iter().filter(|tag| *tag == "ReportLimits");

            asked.count() > reports
        })
        .await;

    assert_eq!(
        world.state().limits.as_ref().unwrap()["homes"][0]["_tag"],
        "Failed"
    );
    assert_eq!(
        fs::read_to_string(&log)
            .unwrap()
            .matches("Could not read the plan limits")
            .count(),
        1
    );
}

fn zcode_database(world: &World) -> rusqlite::Connection {
    let path = world.path(".zcode/cli/db/db.sqlite");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.pragma_update(None, "journal_mode", "wal").unwrap();
    db.execute_batch(include_str!("fixtures/activity/zcode.sql"))
        .unwrap();
    db
}

const ZCODE_SESSION: &str = "e81141b7-d0e1-8c4a-a056-73d539b0c1ca";

#[tokio::test]
async fn zcode_collects_the_conversation_and_its_children_from_a_live_database() {
    let mut world = World::new().await;
    world.collect(&["zcode"]);
    world.state().takes_activity = true;
    world.state().event_version = Some(2);
    let db = zcode_database(&world);
    db.execute_batch(r#"
        insert into message values
          ('dropped','copy',1780480800100,1780480800200,'{"role":"assistant","time":{"created":1780480800100,"completed":1780480800200},"finish":"stream_recovery_discarded","error":{"name":"StreamRecoveryDiscarded"}}',0);
        update message set data=json_set(data,'$.anchor.boundaryMessageId',id) where id='copy-answer';
        update message set data=json_set(data,'$.reasoningLevel','low') where id in ('step','answer');
        insert into model_usage values
          ('answer-request','orchard','answer','main_turn','zai-api','glm-5.3',1780480807000,500,40,10,300,0,null,'first',null,540);
        insert into message values
          ('after-reply','copy',1780480808100,1780480808100,'{"role":"user","time":{"created":1780480808100},"metadata":{"turnSteerDelivery":"guide"}}',4),
          ('file','copy',1780480809000,1780480809000,'{"role":"user","time":{"created":1780480809000}}',5),
          ('after-file','copy',1780480809100,1780480809100,'{"role":"user","time":{"created":1780480809100},"metadata":{"turnSteerDelivery":"guide"}}',6);
        insert into part values
          ('after-reply-text','after-reply','copy',1780480808100,1780480808100,'{"type":"text","text":"Include the seedlings."}',0),
          ('file-part','file','copy',1780480809000,1780480809000,'{"type":"file","url":"Hidden file"}',0),
          ('after-file-text','after-file','copy',1780480809100,1780480809100,'{"type":"text","text":"Summarise the file."}',0);
        insert into turn_usage values ('copy','second','file','completed',1780480810000,null);
    "#).unwrap();
    db.execute_batch("begin immediate; update part set data='{}' where id='p1'")
        .unwrap();
    let child = "bf74d092-014c-8e4a-9949-0e021eb7d5c1";
    let fork = "d802d0c3-c4ee-8350-830c-b0be18d695bc";
    let keys = [ZCODE_SESSION, child, fork].map(|id| key("zcode", id, None));
    world.start();
    world.until_collected(&keys).await;
    world
        .until("the edit and the copied turn reach the hub", |state| {
            state.stored[&keys[2]]
                .activity
                .rows
                .iter()
                .any(|row| row["kind"] == "turn")
                && state.stored[&keys[0]]
                    .activity
                    .rows
                    .iter()
                    .any(|row| row["files"].is_array())
        })
        .await;
    let [parent, helper, copy] = keys.map(|key| world.stored(&key));
    let events = parent.events();
    let turns = copy
        .activity
        .rows
        .iter()
        .filter(|row| row["kind"] == "turn")
        .collect::<Vec<_>>();
    let guides = copy
        .activity
        .rows
        .iter()
        .filter(|row| row["kind"] == "message")
        .collect::<Vec<_>>();
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0]["outcome"], "finished");
    assert_eq!(turns[0]["until"], "2026-06-03T10:00:08.000Z");
    assert_eq!(guides.len(), 2);
    assert_eq!(guides[0]["turn"], turns[0]["key"]);
    assert_eq!(guides[1]["turn"], turns[1]["key"]);
    assert_ne!(guides[0]["turn"], guides[1]["turn"]);
    assert!(!copy.text.contains("Hidden file"));
    assert_eq!(events[0]["at"], "2026-06-03T10:00:00.000Z");
    assert_eq!(
        bodies(&events)
            .iter()
            .filter(|body| **body == "Count the trees.")
            .count(),
        1
    );
    assert_eq!(parent.origin["folder"], "/orchard");
    assert_eq!(helper.origin["parent"], ZCODE_SESSION);
    assert_eq!(copy.origin["forkedFrom"], ZCODE_SESSION);
    assert_eq!(copy.origin["parent"], Value::Null);
    let responses = |events: Vec<Value>| {
        events
            .into_iter()
            .filter(|e| e["kind"] == "usage" && e["background"] != true)
            .map(|e| e["response"].clone())
            .collect::<Vec<_>>()
    };
    let calls = |events: &[Value]| {
        events
            .iter()
            .filter(|e| e["kind"] == "call")
            .map(|e| e["call"].clone())
            .collect::<Vec<_>>()
    };
    let original = calls(&events);
    assert_eq!(calls(&copy.events()), original[..2]);
    assert_ne!(original[0], original[1]);
    let reports = responses(events);
    assert_eq!(reports[0]["uncached"], 500);
    assert_eq!(reports[0]["output"], 80);
    assert_eq!(responses(copy.events()), reports[..2]);
    let facts = &parent.activity.rows;
    assert!(
        facts.iter().any(|row| row["kind"] == "subagent"
            && row["key"] == child
            && row["call"] == original[1])
    );
    assert!(
        facts
            .iter()
            .any(|row| row["key"] == original[0] && row["outcome"] == "failed")
    );
    assert!(facts.iter().any(|row| row["key"] == original[2]
        && row["files"] == json!([{"path":"trees","added":1,"removed":1}])));
    assert_eq!(
        facts
            .iter()
            .filter(|row| row["kind"] == "settings")
            .filter_map(|row| row["effort"].as_str())
            .collect::<Vec<_>>(),
        ["high", "low"]
    );
    assert!(
        facts
            .iter()
            .any(|row| row["kind"] == "compaction" && row["trigger"] == "automatic")
    );
    let sent = json!([parent.text, facts]).to_string();
    assert!(!sent.contains("Hidden"));
    assert!(!sent.contains("orchard1234"));
    assert_eq!(
        world.state().counts,
        json!([{"tool":"zcode","found":3,"collected":3}])
    );
    db.execute_batch("rollback").unwrap();
}

#[tokio::test]
async fn zcode_waits_for_the_last_reply_and_picks_up_an_edit_in_place() {
    let mut world = World::new().await;
    world.collect(&["zcode"]);
    let db = zcode_database(&world);
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    db.execute_batch(&format!(
        "update session set time_updated={now} where id='orchard';
        update message set data=json_remove(data,'$.time.completed') where id='final';
        update part set data=json_set(data,'$.text','Incomplete') where id='p15'"
    ))
    .unwrap();
    let id = key("zcode", ZCODE_SESSION, None);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    assert!(!world.stored(&id).text.contains("Incomplete"));
    db.execute_batch(&format!(
        "update session set time_updated={} where id='orchard';
        update message set data=json_set(data,'$.time.completed',1780480819000) where id='final';
        update part set data=json_set(data,'$.text','All done') where id='p15'",
        now + 1
    ))
    .unwrap();
    world.check_again();
    world
        .until("the reply finishes", |state| {
            state.stored[&id].text.contains("All done")
        })
        .await;
    assert!(!world.stored(&id).text.contains("Incomplete"));
}

#[tokio::test]
async fn zcode_keeps_hidden_context_private_and_accounts_for_recovery_and_cancellation() {
    let mut world = World::new().await;
    world.collect(&["zcode"]);
    world.state().takes_activity = true;
    world.state().event_version = Some(2);
    let db = zcode_database(&world);
    db.execute_batch(r#"
        update message set data=json_set(data,'$.visibility','model-only',
          '$.semantics.transcriptVisibility','hidden') where id='copy-step';
        update part set data=json_set(data,'$.state.output','Inherited result') where id='copy-p6';
        insert into message values
          ('retry','orchard',1780480800300,1780480800600,'{"role":"assistant","time":{"created":1780480800300,"completed":1780480800600},"error":{"data":{"message":"Context exceeded"}},"tokens":{"input":0,"output":0}}',0);
        insert into model_usage values
          ('retry-request','orchard','retry','main_turn','zai-api','glm-5.3',1780480800300,37,9,0,0,0,null,'first',null,46),
          ('discarded','orchard','gone-reply','main_turn','zai-api','glm-5.3',1780480800400,26,4,0,0,0,null,'first',null,30);
        insert into turn_usage values
          ('orchard','first','ask','completed',1780480808100,null),
          ('orchard','last','custom','cancelled',1780480817100,null);
        insert into message values
          ('guide','orchard',1780480816100,1780480816100,'{"role":"user","time":{"created":1780480816100},"metadata":{"turnSteerDelivery":"guide"}}',9);
        insert into part values ('guide-text','guide','orchard',1780480816100,1780480816100,'{"type":"text","text":"Keep it short."}',0);
        insert into message select 'file-a',session_id,time_created,time_updated,data,sequence from message where id='guide';
        insert into message select 'file-b',session_id,time_created,time_updated,data,sequence from message where id='guide';
        insert into part select id||'-file',id,session_id,time_created,time_updated,'{"type":"file","url":"Hidden file"}',0
          from message where id in ('file-a','file-b');
        update message set data=json_set(data,'$.error',json('{"data":{"turnResult":"cancelled","message":"Stopped"}}')) where id='final';
        insert into part values
          ('create','edit','orchard',1780480812000,1780480813000,'{"type":"tool","tool":"Write","callID":"make","state":{"status":"completed","input":{"file_path":"new","content":"one\ntwo\n"},"output":"File created successfully at: new","time":{"start":1780480812000,"end":1780480813000}}}',1);
    "#).unwrap();
    let parent = key("zcode", ZCODE_SESSION, None);
    let copy = key("zcode", "d802d0c3-c4ee-8350-830c-b0be18d695bc", None);
    world.start();
    world.until_collected(&[parent.clone(), copy.clone()]).await;
    world
        .until("activity reaches the hub", |state| {
            state.stored[&parent]
                .activity
                .rows
                .iter()
                .any(|row| row["kind"] == "turn")
        })
        .await;
    let copy = world.stored(&copy);
    assert!(!copy.text.contains("Inherited result"));
    assert!(!copy.text.contains("Checking."));
    assert!(
        !copy
            .activity
            .rows
            .iter()
            .any(|row| row["kind"] == "tool" || row["kind"] == "subagent")
    );
    let stored = world.stored(&parent);
    assert!(!stored.text.contains("Hidden"));
    let events = stored.events();
    let prompts = events
        .iter()
        .filter(|event| event["kind"] == "user")
        .collect::<Vec<_>>();
    assert_eq!(prompts.len(), 4);
    assert_eq!(prompts[3]["body"], "Keep it short.");
    let output = events
        .iter()
        .filter_map(|e| e["response"]["output"].as_u64())
        .sum::<u64>();
    assert_eq!(output, 213);
    let facts = &stored.activity.rows;
    assert!(
        facts
            .iter()
            .any(|row| row["files"] == json!([{"path":"new","added":2,"removed":0}]))
    );
    let turns = facts
        .iter()
        .filter(|row| row["kind"] == "turn")
        .collect::<Vec<_>>();
    assert_eq!(turns.len(), 3);
    assert_eq!(turns[0]["outcome"], "finished");
    assert_eq!(turns[0]["until"], "2026-06-03T10:00:08.100Z");
    assert_eq!(turns[2]["outcome"], "interrupted");
    let messages = facts
        .iter()
        .filter(|row| row["kind"] == "message")
        .collect::<Vec<_>>();
    assert_eq!(messages.len(), 3);
    assert_ne!(messages[1]["key"], messages[2]["key"]);
    for message in messages {
        assert_eq!(message["turn"], turns[2]["key"]);
        assert_eq!(message["outcome"], "delivered");
    }
}

#[tokio::test]
async fn zcode_collects_sampling_usage_on_a_quiet_session_without_a_new_message() {
    let mut world = World::new().await;
    world.collect(&["zcode"]);
    let db = zcode_database(&world);
    let id = key("zcode", ZCODE_SESSION, None);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    db.execute_batch("insert into model_usage values
        ('sampling','orchard',null,'mcp_app_sampling','zai-api','glm-5.3',1780481817100,100,73,0,0,0,null,null,null,173)").unwrap();
    world.check_again();
    world
        .until("the late sample reaches usage", |state| {
            state.stored[&id].is_complete()
                && state.stored[&id]
                    .events()
                    .iter()
                    .any(|e| e["response"]["output"] == 73)
        })
        .await;
}

#[tokio::test]
async fn zcode_counts_cached_input_once_when_a_request_has_no_message() {
    let mut world = World::new().await;
    world.collect(&["zcode"]);
    let db = zcode_database(&world);
    db.execute_batch("
        delete from model_usage;
        insert into model_usage values
          ('inclusive','orchard',null,'compact','zai-api','glm-5.3',1780480808500,100,7,0,20,10,null,null,107,137),
          ('exclusive','orchard',null,'compact','zai-api','glm-5.3',1780480808600,100,8,0,20,10,null,null,null,108),
          ('cached','orchard',null,'compact','zai-api','glm-5.3',1780480808700,0,0,0,20,10,null,null,null,30);
    ").unwrap();
    let id = key("zcode", ZCODE_SESSION, None);
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    let record = saved_record(&world, ZCODE_SESSION).await;
    world.stop().await;

    let mut earlier: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    for entry in earlier["files"].as_object_mut().unwrap().values_mut() {
        entry["parser"] = json!(3);
    }
    fs::write(&record, earlier.to_string()).unwrap();
    db.execute(
        "update model_usage set computed_total_tokens=138 where id='exclusive'",
        [],
    )
    .unwrap();
    world.start();
    world
        .until(
            "the agent corrects usage from the previous reader",
            |state| {
                state.stored[&id]
                    .events()
                    .iter()
                    .any(|e| e["response"]["output"] == 8 && e["response"]["uncached"] == 100)
            },
        )
        .await;
    let stored = world.stored(&id);
    let counts = stored
        .events()
        .into_iter()
        .map(|event| event["response"].clone())
        .filter(|response| response["cached"] == 20 && response["cacheWrite"] == 10)
        .map(|response| {
            (
                response["uncached"].as_u64().unwrap(),
                response["output"].as_u64().unwrap(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(counts, [(70, 7), (100, 8), (0, 0)]);
}

#[tokio::test]
async fn uploaded_sessions_remove_secrets_from_cli_and_mcp_container_logs() {
    let mut world = World::new().await;
    let entries = [
        "KEY=orchard_sample_27",
        "KEY=\"orchard_sample_31\"",
        "KEY=abc123.orchard_sample_32",
        "KEY=hunter2",
        "SIGNING_KEY=orchard_sample_33",
        "API_KEY=orchard_sample_28",
        "Authorization: Bearer orchard_sample_29",
        "https://user:orchard_sample_30@example.test/path",
    ]
    .map(|text| json!({"at":"2026-01-01T00:00:00.000000001Z","stderr":false,"text":text}));
    let reply = json!({"entries":entries,"running":true,"limited":false,"problem":null});
    let mcp = json!({"isError":false,"content":[{"type":"text","text":reply.to_string()}],"structuredContent":reply});
    for (id, tool, arguments, output) in [
        (
            ONE,
            "exec_command",
            json!({"cmd":"fleetfrog containers logs --machine studio --container web --json"}),
            reply,
        ),
        (
            TWO,
            "mcp__fleetfrog__containers-logs",
            json!({"machine":"studio","container":"web"}),
            mcp,
        ),
    ] {
        let log = codex(id)
            .lines()
            .map(|line| {
                let mut row: Value = serde_json::from_str(line).unwrap();
                let payload = &mut row["payload"];
                match payload["type"].as_str() {
                    Some("function_call") => {
                        payload["name"] = json!(tool);
                        payload["arguments"] = json!(arguments.to_string());
                    }
                    Some("function_call_output") => payload["output"] = json!(output.to_string()),
                    _ => {}
                }
                format!("{row}\n")
            })
            .collect::<String>();
        world.write(&format!(".codex/sessions/{}", codex_name(id)), log, 1);
    }
    world.start();
    let keys = [key("codex", ONE, None), key("codex", TWO, None)];
    world.until_collected(&keys).await;
    for key in keys {
        let stored = world.stored(&key);
        assert!(stored.text.contains("example.test/path"));
        assert!(!stored.text.contains("orchard_sample_"));
        assert!(!stored.text.contains("hunter2"));
        assert!(stored.text.contains("KEY=[redacted]"));
        assert!(stored.text.contains("Bearer [redacted]"));
        assert!(stored.text.contains("user:[redacted]@example.test"));
    }
}
#[tokio::test]
async fn antigravity_keeps_a_corrected_generation_with_and_without_an_append() {
    let mut world = World::new().await;
    world.collect(&["antigravity"]);
    let path = antigravity_log(FIXTURE_ID);
    let db = antigravity_database(
        &world,
        FIXTURE_ID,
        "create table gen_metadata(idx integer primary key,data blob,size integer);",
    );
    let save = |output| {
        db.execute(
            "insert or replace into gen_metadata values(0,?1,0)",
            [antigravity_generation(1, "first", output)],
        )
        .unwrap();
    };
    let id = key("antigravity", FIXTURE_ID, None);
    save(7);
    world.write(
        &path,
        antigravity_prompt(0, "Count.") + &antigravity_reply(1, "One."),
        0,
    );
    world.start();
    world.until_collected(std::slice::from_ref(&id)).await;
    assert_eq!(
        usage_counted(&world.stored(&id)),
        [("antigravity:first".to_owned(), 7)]
    );
    save(9);
    append(&world, &path, &antigravity_prompt(2, "And again."));
    world.check_again();
    world
        .until("the next prompt is stored", |state| {
            let stored = &state.stored[&id];
            stored.is_complete() && bodies(&stored.events()).contains(&"And again.")
        })
        .await;
    assert_eq!(
        usage_counted(&world.stored(&id)),
        [("antigravity:first".to_owned(), 9)]
    );
    save(11);
    world.check_again();
    world
        .until(
            "the database correction arrives without an append",
            |state| {
                let stored = &state.stored[&id];
                stored.is_complete()
                    && usage_counted(stored) == [("antigravity:first".to_owned(), 11)]
            },
        )
        .await;
}

#[tokio::test]
async fn a_session_names_no_repository_while_repositories_are_off() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", Some("git@github.com:fruit/orchard.git"));
    world.program(
        "git",
        "#!/bin/sh\necho \"$*\" >> \"$HOME/git-calls\"\nPATH=\"${PATH#*:}\" exec git \"$@\"\n",
    );
    let folder = world.text_path("Projects/orchard");
    let session = "11111111-1111-4111-8111-111111111111";
    let row = json!({"type": "user", "cwd": folder, "sessionId": session,
        "timestamp": "2026-01-01T00:00:00.000Z",
        "message": {"role": "user", "content": "Prune"}});
    world.write(
        &format!(".claude/projects/orchard/{session}.jsonl"),
        format!("{row}\n"),
        60,
    );
    let denied = world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world.start();
    world
        .until("the session is stored", |state| !state.stored.is_empty())
        .await;

    let origins: Vec<_> = world
        .state()
        .stored
        .values()
        .map(|stored| stored.origin.clone())
        .collect();
    assert_eq!(origins[0]["folder"], json!(folder));
    assert!(origins[0].get("repository").is_none_or(Value::is_null));
    let calls = std::fs::read_to_string(world.path("git-calls")).unwrap_or_default();
    assert!(
        calls.lines().all(|call| call.ends_with("--version")),
        "{calls}"
    );
    world.stop().await;
}
