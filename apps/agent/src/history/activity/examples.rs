use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use super::super::sources::{SessionFile, Source, session_file};
use super::super::transcript::{Checkpoint, Reading, read};
use super::super::upload::Ended;
use super::super::{antigravity, grok, opencode_database, zcode_database};
use super::upload::{ActivityUpload, Batch};
use super::{beginning, shortened};
use crate::protocol::{HistoryTool, Recording};
use crate::test_support::Sandbox;

const RECORDED: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/protocol/src/domain/sessionActivity.recorded.json"
);

const TOOLS: [HistoryTool; 9] = [
    HistoryTool::Codex,
    HistoryTool::ClaudeCode,
    HistoryTool::Deepseek,
    HistoryTool::GrokBuild,
    HistoryTool::Pi,
    HistoryTool::Opencode,
    HistoryTool::KimiCode,
    HistoryTool::Antigravity,
    HistoryTool::Zcode,
];

fn fixture(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/activity")
        .join(name);

    std::fs::read_to_string(path).unwrap()
}

fn name(tool: HistoryTool) -> String {
    json!(tool).as_str().unwrap().to_owned()
}

fn file(tool: HistoryTool, home: &Sandbox) -> SessionFile {
    if tool == HistoryTool::Zcode {
        return zcode_database::example(home);
    }
    if tool == HistoryTool::Opencode {
        return opencode_database::example(home);
    }

    if tool == HistoryTool::Antigravity {
        return antigravity::example(home);
    }

    let log = fixture(&format!("{}.jsonl", name(tool)));

    if tool == HistoryTool::GrokBuild {
        let agent = "agent-11111111-1111-4111-8111-111111111111";
        let project = PathBuf::from(home.path("projects/orchard"));
        let transcripts = project.join("agent-transcripts").join(agent);

        std::fs::create_dir_all(&transcripts).unwrap();
        std::fs::write(transcripts.join(format!("{agent}.jsonl")), log).unwrap();
        for store in ["store", "resumed-elsewhere"] {
            let store = project.join("sdk-agent-store").join(store);

            std::fs::create_dir_all(&store).unwrap();
            Connection::open(store.join("index.db"))
                .unwrap()
                .execute_batch(&fixture("grok-build.sql"))
                .unwrap();
        }
        return grok::list(Path::new(&home.path("projects"))).remove(0);
    }

    log_file(tool, home, &log)
}

fn log_file(tool: HistoryTool, home: &Sandbox, log: &str) -> SessionFile {
    let path = PathBuf::from(home.path(&format!("{}.jsonl", name(tool))));
    let recording = Recording {
        session: "0f8fad5b-d9cb-469f-a165-70867728950e".to_owned(),
        subagent: None,
    };

    std::fs::write(&path, log).unwrap();
    session_file(path, tool, recording, Source::Log).unwrap()
}

fn facts_from(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
) -> (Vec<Value>, Checkpoint) {
    let mut facts = Vec::new();
    let end = read(
        file,
        from,
        until,
        || false,
        |reading| {
            if let Reading::Activity { row, .. } = reading {
                facts.push(row);
            }
            Ok(())
        },
    )
    .unwrap();

    (facts, end)
}

#[test]
fn readers_record_the_activity_the_hub_is_tested_with() {
    let home = Sandbox::new();
    let recorded: Map<String, Value> = TOOLS
        .into_iter()
        .map(|tool| {
            let file = file(tool, &home);
            let from = Checkpoint::start(tool, Some(3));
            let (facts, _) = facts_from(&file, &from, None);

            (name(tool), Value::Array(facts))
        })
        .collect();
    let recorded = Value::Object(recorded);

    if std::env::var_os("RECORD_ACTIVITY").is_some() {
        let text = serde_json::to_string_pretty(&recorded).unwrap() + "\n";

        std::fs::write(RECORDED, text).unwrap();
    }

    let expected: Value =
        serde_json::from_str(&std::fs::read_to_string(RECORDED).unwrap()).unwrap();

    assert_eq!(recorded, expected);
}

#[test]
fn pi_times_parallel_calls_individually_when_results_are_saved_together() {
    let home = Sandbox::new();
    let tool = HistoryTool::Pi;
    let (facts, _) = facts_from(&file(tool, &home), &Checkpoint::start(tool, Some(3)), None);
    let duration = |key: &str| {
        let fact = facts.iter().find(|row| row["key"] == key)?;
        let start = crate::time::Utc::parse(fact["at"].as_str()?)?;
        let end = crate::time::Utc::parse(fact["until"].as_str()?)?;
        Some(end.millis() - start.millis())
    };

    assert_eq!(duration("toolu_branch"), Some(418));
    assert_eq!(duration("toolu_slow"), Some(1017));
}

#[test]
fn a_credential_that_ends_far_past_the_preview_never_shows() {
    let secret = "s3cret ".repeat(300);
    let command = format!("water --password \"{secret}\"");

    assert!(!shortened(&command).contains("s3cret"));
}

fn row_ends(file: &SessionFile) -> Vec<u64> {
    let mut ends = Vec::new();
    let start = Checkpoint::start(file.key.tool, Some(3));

    read(
        file,
        &start,
        None,
        || false,
        |reading| {
            if let Reading::RowEnd(checkpoint) = reading {
                ends.push(checkpoint.offset);
            }
            Ok(())
        },
    )
    .unwrap();
    assert!(ends.len() > 10);
    ends
}

#[test]
fn stopping_after_any_row_and_saving_the_checkpoint_changes_nothing() {
    let home = Sandbox::new();

    for tool in [
        HistoryTool::Codex,
        HistoryTool::ClaudeCode,
        HistoryTool::Deepseek,
        HistoryTool::Pi,
        HistoryTool::Opencode,
        HistoryTool::KimiCode,
        HistoryTool::Antigravity,
        HistoryTool::Zcode,
    ] {
        let file = file(tool, &home);
        let (whole, end) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);

        for offset in row_ends(&file) {
            let (mut facts, stopped) =
                facts_from(&file, &Checkpoint::start(tool, Some(3)), Some(offset));
            let saved = serde_json::from_str(&serde_json::to_string(&stopped).unwrap()).unwrap();
            let (rest, resumed) = facts_from(&file, &saved, None);

            facts.extend(rest);
            assert_eq!(facts, whole);
            assert_eq!(resumed.activity, end.activity);
        }
    }
}

fn uploaded(upload: ActivityUpload) -> (Vec<Batch>, Ended) {
    let (sizes, requested) = mpsc::channel(1);
    let (sender, mut received) = mpsc::channel(1);
    let reading =
        std::thread::spawn(move || upload.read_batches(|| false, requested, sender).unwrap());
    let mut batches = Vec::new();

    loop {
        let _ = sizes.blocking_send(600);
        let Some(batch) = received.blocking_recv() else {
            return (batches, reading.join().unwrap().0);
        };
        batches.push(batch);
    }
}

#[test]
fn codex_renames_record_both_paths_without_counting_the_patch_twice() {
    let home = Sandbox::new();
    let tool = HistoryTool::Codex;
    let change = json!({"type":"event_msg","payload":{"type":"item_completed","item":{
        "type":"FileChange","id":"move","status":"completed","changes":{
            "/orchard/old.rs":{"type":"update","move_path":"/orchard/new.rs",
                "unified_diff":"@@ -1 +1,2 @@\n-old\n+new\n+another"}
        }
    }}});
    let file = log_file(tool, &home, &format!("{change}\n"));
    let (facts, _) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);

    assert_eq!(
        facts[0]["files"],
        json!([
            {"path":"/orchard/old.rs","added":2,"removed":1},
            {"path":"/orchard/new.rs","added":0,"removed":0}
        ])
    );

    let call = json!({"type":"response_item","payload":{
        "type":"custom_tool_call","name":"apply_patch","call_id":"move","input":"patch"
    }});
    let output = json!({"type":"response_item","payload":{
        "type":"custom_tool_call_output","call_id":"move","output":"Success"
    }});
    let before = format!("{call}\n{change}\n");
    let file = log_file(tool, &home, &format!("{before}{output}\n"));
    let (_, checkpoint) = facts_from(
        &file,
        &Checkpoint::start(tool, Some(3)),
        Some(before.len() as u64),
    );
    let saved = serde_json::to_vec(&checkpoint).unwrap();
    let (direct, _) = facts_from(&file, &serde_json::from_slice(&saved).unwrap(), None);
    assert_eq!(
        direct.iter().find_map(|row| row.get("files")),
        Some(&facts[0]["files"])
    );

    let mut failed = change;
    failed["payload"]["item"]["status"] = json!("failed");
    let file = log_file(tool, &home, &format!("{call}\n{failed}\n{output}\n"));
    let (rows, _) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);
    assert!(rows.iter().all(|row| row.get("files").is_none()));
}

#[test]
fn claude_records_only_successful_notebook_edits() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let call = json!({"type":"assistant","message":{"role":"assistant","content":[
        {"type":"tool_use","id":"cell","name":"NotebookEdit","input":{"notebook_path":"fruit.ipynb"}}
    ]}});
    let result = json!({"type":"user","message":{"role":"user","content":[
        {"type":"tool_result","tool_use_id":"cell","content":"Done"}
    ]},"toolUseResult":{"notebook_path":"fruit.ipynb","edit_mode":"replace",
        "old_source":"apple","new_source":"lime\npear"}});
    let mut insert = result.clone();
    insert["toolUseResult"]["edit_mode"] = json!("insert");
    let mut delete = result.clone();
    delete["toolUseResult"]["edit_mode"] = json!("delete");
    let mut failed = result.clone();
    failed["message"]["content"][0]["is_error"] = json!(true);
    let mut error = result.clone();
    error["toolUseResult"]["error"] = json!("No such cell");
    let mut read = result.clone();
    read["toolUseResult"] = json!({"notebook_path":"fruit.ipynb","cells":[]});
    for (row, counts) in [
        (result, Some((2, 1))),
        (insert, Some((2, 0))),
        (delete, Some((0, 1))),
        (failed, None),
        (error, None),
        (read, None),
    ] {
        let file = log_file(tool, &home, &format!("{call}\n{row}\n"));
        let (facts, _) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);
        let files = facts.iter().find_map(|fact| fact.get("files"));

        assert_eq!(
            files.cloned(),
            counts.map(|(added, removed)| json!([
                {"path":"fruit.ipynb","added":added,"removed":removed}
            ]))
        );
    }
}

#[test]
fn claude_counts_the_recorded_attachment_even_when_it_ends_mid_instruction() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let shortened = format!(
        "{}{}",
        "Pick 🪴".repeat(3200),
        "\n\n[... skill content truncated for compaction; use Read on the skill path if you need the full text]"
    );
    let text = "Base directory for this skill: /example/plant\n\nSow in spring.";
    let command = |uuid: &str| {
        json!({
            "type":"user", "uuid":uuid,
            "message":{"role":"user","content":"<command-message>prune</command-message>\n<command-name>/prune</command-name>\n<command-args>pear</command-args>"}
        })
    };
    let activation = |parent: &str| {
        json!({
            "type":"user","isMeta":true,"uuid":"slash","parentUuid":parent,
            "message":{"role":"user","content":[{"type":"text","text":text}]}
        })
    };
    let rows = [
        command("first"),
        activation("another"),
        command("second"),
        activation("second"),
        command("third"),
        json!({
            "type":"user","isMeta":true,"uuid":"no-parent",
            "message":{"role":"user","content":text.replace("/plant", "/prune")}
        }),
        json!({
            "type":"attachment","uuid":"copy","timestamp":"2026-12-18T10:00:00Z",
            "attachment":{"type":"invoked_skills","skills":[
                {"name":"prune","path":"/example/prune/SKILL.md","content":shortened},
                {"name":"garden:plant","content":"Plant 🪴"}
            ]}
        }),
        json!({"type":"user","isMeta":true,"sourceToolUseID":"private-notes.md",
            "message":{"role":"user","content":text}}),
    ];
    let log = rows
        .iter()
        .map(|row| format!("{row}\n"))
        .collect::<String>();
    let file = log_file(tool, &home, &log);
    let start = Checkpoint::start(tool, Some(3));
    let (rows, _) = facts_from(&file, &start, None);
    let sizes = rows
        .iter()
        .filter(|row| row["kind"] == "skill")
        .collect::<Vec<_>>();
    assert_eq!(sizes.len(), 5);
    assert_eq!(sizes[0]["event"], 3);
    assert_eq!(sizes[1]["event"], 5);
    assert_eq!(sizes[2]["characters"], shortened.chars().count());
    assert_eq!(sizes[3]["reattached"], "garden:plant");
    assert_eq!(sizes[3]["characters"], 7);
    let wire = json!(sizes).to_string();
    for private in ["private-notes.md", "Sow in spring", "Pick", "/example/"] {
        assert!(!wire.contains(private));
    }
}

#[test]
fn claude_sizes_match_when_a_checkpoint_separates_a_reminder_and_the_full_instructions() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let start = Checkpoint::start(tool, Some(3));
    let call = json!({"type":"assistant","message":{"role":"assistant","content":[
        {"type":"tool_use","id":"repeat","name":"Skill","input":{"skill":"prune"}}
    ]}});
    let result = json!({"type":"user","message":{"role":"user","content":[
        {"type":"tool_result","tool_use_id":"repeat","content":"Launching skill: prune"}
    ]}});
    let meta = |text: &str| {
        json!({"type":"user","isMeta":true,"sourceToolUseID":"repeat",
        "message":{"role":"user","content":text}})
    };
    let text = "Base directory for this skill: /example/prune\n\nCut 🪴";
    let notice = meta("Use the previously loaded skill.");
    let first = format!("{call}\n{result}\n{notice}\n");
    let file = log_file(tool, &home, &format!("{first}{}\n", meta(text)));
    let (mut rows, checkpoint) = facts_from(&file, &start, Some(first.len() as u64));
    let (later, end) = facts_from(&file, &checkpoint, None);
    rows.extend(later);
    let (whole, full_end) = facts_from(&file, &start, None);
    assert_eq!(end, full_end);
    assert_eq!(rows, whole);
    let skills = rows
        .iter()
        .filter(|row| row["kind"] == "skill")
        .collect::<Vec<_>>();
    assert_eq!(skills.len(), 2);
    assert_eq!(skills[0]["notice"], true);
    assert_eq!(skills[0]["key"], skills[1]["key"]);
    assert_eq!(
        skills[1],
        &json!({"kind":"skill","key":crate::sha256_hex(b"repeat"),"characters":text.chars().count()})
    );
    let legacy = Checkpoint::start(tool, Some(2));
    let (older, old_end) = facts_from(&file, &legacy, None);
    assert_eq!(old_end.position, end.position);
    assert!(older.iter().all(|row| row["kind"] != "skill"));
}

#[test]
fn an_upload_resumed_after_any_batch_sends_exactly_the_rest() {
    let home = Sandbox::new();

    for tool in TOOLS {
        let file = file(tool, &home);
        let start = Checkpoint::start(tool, Some(3));
        let (facts, end) = facts_from(&file, &start, None);
        let upload = |from: &Checkpoint, resume| {
            uploaded(ActivityUpload {
                file: file.clone(),
                from: from.clone(),
                resume,
                end: end.clone(),
            })
        };
        let (batches, ended) = upload(&start, beginning(super::version(tool, Some(3))));
        let rows = |batches: &[Batch]| -> Vec<Value> {
            batches
                .iter()
                .flat_map(|batch| batch.rows.clone())
                .collect()
        };
        let mut sent = &start;

        assert_eq!(ended, Ended::Complete);
        assert!(batches.len() > 1);
        assert_eq!(rows(&batches), facts);
        assert_eq!(
            batches.last().unwrap().to,
            end.activity.as_ref().unwrap().position
        );

        for (index, batch) in batches.iter().enumerate() {
            sent = batch.checkpoint.as_ref().unwrap_or(sent);

            for from in [sent, &start] {
                let (rest, ended) = upload(from, batch.to.clone());

                assert_eq!(ended, Ended::Complete);
                assert_eq!(rows(&rest), rows(&batches[index + 1..]));
            }
        }

        for batch in &batches[..batches.len() - 1] {
            assert!(batch.to.events < end.events);
        }

        let mut elsewhere = batches[0].to.clone();

        elsewhere.chain = "0".repeat(32);

        let (none, ended) = upload(&start, elsewhere);

        assert_eq!((none.len(), ended), (0, Ended::Diverged));
    }
}

#[test]
fn a_blocked_kimi_turn_does_not_record_a_failed_reply() {
    let mut reader = super::kimi::Reader::default();
    let mut emitted = super::Emitted::default();
    let mut facts = Vec::new();

    reader.visit(
        &json!({"type":"turn.prompt","turnId":1}),
        &emitted,
        &mut facts,
    );
    emitted.record(1, &json!({"kind":"user"}));
    reader.visit(
        &json!({"type":"context.append_message","message":{"role":"user"}}),
        &emitted,
        &mut facts,
    );
    reader.visit(
        &json!({"type":"turn.ended","reason":"blocked"}),
        &emitted,
        &mut facts,
    );

    assert_eq!(facts, [json!({"kind":"turn","key":"1","event":1})]);
}

#[test]
fn kimi_keeps_both_runs_of_a_resumed_subagent() {
    let home = Sandbox::new();
    let tool = HistoryTool::KimiCode;
    let first = fixture("kimi-code.jsonl");
    let resumed = r#"{"type":"subagent.spawned","subagentId":"agent-0","taskId":"agent-limes","parentToolCallId":"Agent:9","time":1797588020000}
{"type":"subagent.completed","subagentId":"agent-0","time":1797588022000}
"#;
    let file = log_file(tool, &home, &format!("{first}{resumed}"));
    let (before, checkpoint) = facts_from(
        &file,
        &Checkpoint::start(tool, Some(3)),
        Some(first.len() as u64),
    );
    let (after, _) = facts_from(&file, &checkpoint, None);
    let runs = |facts: Vec<Value>| {
        facts
            .into_iter()
            .filter(|row| row["kind"] == "subagent")
            .collect::<Vec<_>>()
    };
    let before = runs(before);
    let after = runs(after);
    for run in [&before, &after] {
        assert_eq!(run.len(), 2);
        assert_eq!(run[0]["key"], run[1]["key"]);
        assert_eq!(run[1]["outcome"], "finished");
    }
    assert_ne!(before[0]["key"], after[0]["key"]);
}

#[test]
fn kimi_keeps_swarm_siblings_and_resumes_without_task_ids_separate() {
    let home = Sandbox::new();
    let tool = HistoryTool::KimiCode;
    let mut log = String::from("{\"type\":\"metadata\",\"protocol_version\":\"1.5\"}\n");
    for (call, agent, time) in [
        ("Swarm:1", "agent-0", 1797588012000_i64),
        ("Swarm:1", "agent-1", 1797588012000),
        ("Swarm:2", "agent-0", 1797588020000),
    ] {
        let start = json!({"type":"subagent.spawned","subagentId":agent,"parentToolCallId":call,"time":time});
        let end = json!({"type":"subagent.completed","subagentId":agent,"time":time+1000});
        log.push_str(&format!("{start}\n{end}\n"));
    }
    let file = log_file(tool, &home, &log);
    let (facts, _) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);
    let completed = facts
        .iter()
        .filter(|row| row["outcome"] == "finished")
        .map(|row| row["key"].as_str().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(completed.len(), 3);
}

#[test]
fn antigravity_uses_the_exit_code_of_a_completed_command() {
    let home = Sandbox::new();
    let tool = HistoryTool::Antigravity;
    let log = r#"{"step_index":0,"type":"PLANNER_RESPONSE","tool_calls":[{"name":"run_command","args":{"CommandLine":"false"}},{"name":"run_command","args":{"CommandLine":"true"}}]}
{"step_index":1,"source":"MODEL","type":"GENERIC","status":"DONE","exit_code":1}
{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","exit_code":0}
"#;
    let file = log_file(tool, &home, log);
    let (facts, _) = facts_from(&file, &Checkpoint::start(tool, Some(3)), None);
    let results: Vec<_> = facts.iter().filter(|row| row["kind"] == "tool").collect();

    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["outcome"], "failed");
    assert_eq!(results[0]["exitCode"], 1);
}

#[test]
fn claude_keeps_the_request_around_an_inline_skill_and_counts_only_the_instructions() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let command = "<command-message>prune</command-message>\n<command-name>/prune</command-name>\n<command-args>the pear tree</command-args>";
    let skill = "Base directory for this skill: /example/prune\n\nCut above a bud.";
    let person = "Please /prune the pear tree";
    let delegated = "[T3 Code: the agent in T3 thread \"orchard\" sent this message, not the user.]\n\nPlease /prune the pear tree";
    for (parent, prompt, expected) in [
        ("first", person, person),
        ("first", delegated, delegated),
        ("other", person, command),
        ("first", "/prune the pear tree", command),
        ("first", "Please /prune the apple tree", command),
        (
            "first",
            "Base directory for this skill: /prune the pear tree",
            command,
        ),
    ] {
        let first =
            json!({"type":"user","uuid":"first","message":{"role":"user","content":command}});
        let meta = json!({"type":"user","uuid":"loaded","parentUuid":parent,"isMeta":true,
            "message":{"role":"user","content":[{"type":"text","text":prompt},{"type":"text","text":skill}]}});
        let file = log_file(tool, &home, &format!("{first}\n{meta}\n"));
        let start = Checkpoint::start(tool, Some(3));
        assert_eq!(start.parser_version(), 5);
        let (_, partial) = facts_from(&file, &start, Some(first.to_string().len() as u64 + 1));
        assert!(!partial.precedes(&file).unwrap());
        let mut transcript = String::new();
        let mut skills = Vec::new();
        read(
            &file,
            &start,
            None,
            || false,
            |reading| {
                match reading {
                    Reading::Piece(piece) => transcript.push_str(piece.text),
                    Reading::Activity { row, .. } if row["kind"] == "skill" => skills.push(row),
                    _ => (),
                }
                Ok(())
            },
        )
        .unwrap();
        let prompts = transcript
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|event| event["kind"] == "user")
            .map(|event| event["body"].clone())
            .collect::<Vec<_>>();
        assert_eq!(prompts, [json!(expected)]);
        assert!(!transcript.contains("Cut above"));
        if parent != "first" || prompt.starts_with("Base directory") {
            assert!(skills.is_empty());
            continue;
        }
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0]["event"], 1);
        assert_eq!(skills[0]["characters"], skill.chars().count());
        assert_eq!(skills[0]["command"], "prune");
    }
}

#[test]
fn a_skill_load_appended_while_reading_a_command_waits_for_the_next_scan() {
    use std::io::Write;
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let first = json!({"type":"user","uuid":"first","message":{"role":"user","content":
        "<command-message>prune</command-message>\n<command-name>/prune</command-name>"}});
    let meta = json!({"type":"user","uuid":"loaded","parentUuid":"first","isMeta":true,
        "message":{"role":"user","content":[{"type":"text","text":"Please /prune"},
        {"type":"text","text":"Base directory for this skill: /example/prune\n\nCut above a bud."}]}});
    let file = log_file(tool, &home, &format!("{first}\n"));
    let start = Checkpoint::start(tool, Some(3));
    let mut appended = false;
    let partial = read(
        &file,
        &start,
        None,
        || false,
        |reading| {
            if matches!(reading, Reading::Piece(_)) && !appended {
                appended = true;
                writeln!(
                    std::fs::OpenOptions::new().append(true).open(&file.path)?,
                    "{meta}"
                )?;
            }
            Ok(())
        },
    )
    .unwrap();
    assert!(appended);
    assert_eq!(partial.offset, file.size);
    assert!(!partial.precedes(&file).unwrap());
    let mut transcript = String::new();
    read(
        &file,
        &start,
        None,
        || false,
        |reading| {
            if let Reading::Piece(piece) = reading {
                transcript.push_str(piece.text);
            }
            Ok(())
        },
    )
    .unwrap();
    assert!(transcript.contains("Please /prune"));
}
