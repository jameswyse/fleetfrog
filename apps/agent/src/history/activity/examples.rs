use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use super::super::record::{Record, Scan};
use super::super::sources::{SessionFile, Source, session_file};
use super::super::transcript::{Checkpoint, EventForm, Reading, SkillCoverage, read};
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
            let mut from = Checkpoint::start(tool, EventForm::Extended);
            if tool == HistoryTool::ClaudeCode {
                from.skill_coverage = Some(SkillCoverage::default());
            }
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
fn a_credential_that_ends_far_past_the_preview_never_shows() {
    let secret = "s3cret ".repeat(300);
    let command = format!("water --password \"{secret}\"");

    assert!(!shortened(&command).contains("s3cret"));
}

fn row_ends(file: &SessionFile) -> Vec<u64> {
    let mut ends = Vec::new();
    let start = Checkpoint::start(file.key.tool, EventForm::Extended);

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
        let (whole, end) = facts_from(&file, &Checkpoint::start(tool, EventForm::Extended), None);

        for offset in row_ends(&file) {
            let (mut facts, stopped) = facts_from(
                &file,
                &Checkpoint::start(tool, EventForm::Extended),
                Some(offset),
            );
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
    let mut start = Checkpoint::start(tool, EventForm::Extended);
    start.skill_coverage = Some(SkillCoverage::default());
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
fn a_recovered_transcript_can_gain_an_attachment_without_more_events() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let mut start = Checkpoint::start(tool, EventForm::Extended);
    let old = fixture("claude-code.jsonl");
    let file = log_file(tool, &home, &old);
    let (_, transcript) = facts_from(&file, &start, None);
    let mut record: Record = serde_json::from_value(json!({
        "pairing":{"hub":"orchard","machine":"test"}, "files":{}
    }))
    .unwrap();
    record.read_by(Some(3));
    start.skill_coverage = record.skill_coverage(&file, transcript.position.pieces);
    let (prior, end) = facts_from(&file, &start, None);
    assert!(prior.iter().all(|fact| fact["kind"] != "skill"));
    record.insert(
        &file,
        Scan {
            end,
            continued: false,
        },
    );
    let added = json!({"type":"attachment","uuid":"new","attachment":{
        "type":"invoked_skills","skills":[{"name":"prune","content":"Cut."}]
    }});
    let file = log_file(tool, &home, &format!("{old}{added}\n"));
    start.skill_coverage = record.skill_coverage(&file, transcript.position.pieces);
    let (rows, end) = facts_from(&file, &start, None);
    assert_eq!(end.position, transcript.position);
    let sizes = rows
        .iter()
        .filter(|row| row["kind"] == "skill")
        .collect::<Vec<_>>();
    assert_eq!(sizes.len(), 1);
    assert_eq!(sizes[0]["characters"], 4);
}

#[test]
fn claude_sizes_recognize_a_reminder_split_by_an_agent_upgrade() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let call = json!({"type":"assistant","message":{"role":"assistant","content":[
        {"type":"tool_use","id":"repeat","name":"Skill","input":{"skill":"prune"}}
    ]}});
    let result = json!({"type":"user","message":{"role":"user","content":[
        {"type":"tool_result","tool_use_id":"repeat","content":"Launching skill: prune"}
    ]}});
    let note = json!({"type":"user","isMeta":true,"sourceToolUseID":"repeat",
        "message":{"role":"user","content":"Use the previously loaded skill."}});
    let log = format!("{call}\n{result}\n");
    let old = log_file(tool, &home, &log);
    let start = Checkpoint::start(tool, EventForm::Extended);
    let mut legacy = json!(facts_from(&old, &start, None).1);
    legacy["activity"]["reader"]["ClaudeCode"]
        .as_object_mut()
        .unwrap()
        .remove("skill_calls");
    let mut record: Record = serde_json::from_value(json!({
        "pairing":{"hub":"orchard","machine":"test"}, "files":{}
    }))
    .unwrap();
    record.read_by(Some(2));
    record.insert(
        &old,
        Scan {
            end: serde_json::from_value(legacy).unwrap(),
            continued: false,
        },
    );
    record.read_by(Some(3));
    assert!(record.current(&old).is_some());
    let file = log_file(tool, &home, &format!("{log}{note}\n"));
    let mut from = record.earlier(&file).cloned().unwrap_or(start);
    from.skill_coverage = record.skill_coverage(&file, 0);
    let (facts, _) = facts_from(&file, &from, None);
    assert!(facts.iter().any(|row| row["notice"] == true));
}

#[test]
fn skill_sizes_start_at_the_upgrade_and_replay_without_sending_the_text() {
    let home = Sandbox::new();
    let tool = HistoryTool::ClaudeCode;
    let text = "Base directory for this skill: /example/prune\n\nCut 🪴";
    let meta = |id: &str| {
        json!({
            "type":"user", "isMeta":true, "sourceToolUseID":id,
            "message":{"role":"user","content":[{"type":"text","text":text}]}
        })
    };
    let first = format!("{}\n", meta("old"));
    let previous = log_file(tool, &home, &first);
    let mut copy = meta("copy");
    copy["forkedFrom"] = json!("prior");
    let mut slash = meta("unused");
    slash["uuid"] = json!("activation");
    slash["sourceToolUseID"] = Value::Null;
    let mut log = first.clone();
    for row in [
        meta("new"),
        copy,
        json!({"type":"user","message":{"role":"user","content":"<command-message>prune</command-message>\n<command-name>/prune</command-name>"}}),
        slash,
        meta("/example/secret"),
        json!({"type":"attachment","uuid":"added","attachment":{"type":"invoked_skills","skills":[
            {"name":"prune","content":"Cut."},{"name":"plant","content":"Sow. 🪴"},
            {"name":"/example/secret","content":"Hidden."},{"name":"dry","content":""}
        ]}}),
    ] {
        log.push_str(&format!("{row}\n"));
    }
    let file = log_file(tool, &home, &log);
    let start = Checkpoint::start(tool, EventForm::Extended);
    let (old, original) = facts_from(&file, &start, None);
    assert!(old.iter().all(|fact| fact["kind"] != "skill"));
    let mut record: Record = serde_json::from_value(json!({
        "pairing":{"hub":"orchard","machine":"test"}, "files":{}
    }))
    .unwrap();
    record.read_by(Some(2));
    assert_eq!(record.skill_coverage(&previous, 0), None);
    record.insert(
        &previous,
        Scan {
            end: facts_from(&file, &start, Some(first.len() as u64)).1,
            continued: false,
        },
    );
    let encoded = serde_json::to_string(&record).unwrap();
    assert!(!encoded.contains("skill_coverages"));
    record = serde_json::from_str(&encoded).unwrap();
    record.read_by(Some(3));
    let mut saved = record.last_read(&previous).unwrap().clone();
    saved.skill_coverage = record.skill_coverage(&file, 0);
    let (facts, end) = facts_from(&file, &saved, None);
    assert_eq!(end.position, original.position);
    let skills = |facts: Vec<Value>| {
        facts
            .into_iter()
            .filter(|fact| fact["kind"] == "skill")
            .collect::<Vec<_>>()
    };
    let measured = skills(facts);
    assert_eq!(measured.len(), 4);
    assert_eq!(
        measured[0],
        json!({"kind":"skill","key":crate::sha256_hex(b"new"),"characters":text.chars().count()})
    );
    assert_eq!(measured[1]["key"], crate::sha256_hex(b"activation"));
    assert_eq!(measured[1]["event"], 4);
    assert_eq!(measured[2]["reattached"], "prune");
    assert_eq!(measured[2]["characters"], 4);
    assert_eq!(measured[3]["reattached"], "plant");
    assert_eq!(measured[3]["characters"], 6);
    assert!(!json!(measured).to_string().contains("example"));
    record.insert(
        &file,
        Scan {
            end: end.clone(),
            continued: true,
        },
    );
    let mut idle = file.clone();
    idle.active = false;
    assert!(record.current(&idle).is_none());
    let mut reread = record
        .earlier(&idle)
        .cloned()
        .unwrap_or_else(|| start.clone());
    reread.skill_coverage = record.skill_coverage(&idle, 0);
    assert_eq!(skills(facts_from(&idle, &reread, None).0), measured);
    record.read_by(Some(2));
    let partial = facts_from(&file, &start, Some(first.len() as u64)).1;
    record.describe(&file, partial);
    let mut resumed: Record = serde_json::from_slice(&record.encode()).unwrap();
    resumed.read_by(Some(3));
    assert!(resumed.described(&file).is_none());
    assert!(resumed.current(&file).is_none());
    record.keep_only(&[]);
    record = serde_json::from_slice(&record.encode()).unwrap();
    record.read_by(Some(3));
    reread.skill_coverage = record.skill_coverage(&idle, end.position.pieces);
    assert_eq!(skills(facts_from(&idle, &reread, None).0), measured);
    record.read_by(Some(2));
    assert_eq!(record.skill_coverage(&idle, 0), None);
    let (batches, status) = uploaded(ActivityUpload {
        file,
        from: start,
        resume: beginning(),
        end,
    });
    assert_eq!(status, Ended::Complete);
    assert_eq!(
        skills(batches.into_iter().flat_map(|batch| batch.rows).collect()),
        measured
    );
}

#[test]
fn an_upload_resumed_after_any_batch_sends_exactly_the_rest() {
    let home = Sandbox::new();

    for tool in TOOLS {
        let file = file(tool, &home);
        let start = Checkpoint::start(tool, EventForm::Extended);
        let (facts, end) = facts_from(&file, &start, None);
        let upload = |from: &Checkpoint, resume| {
            uploaded(ActivityUpload {
                file: file.clone(),
                from: from.clone(),
                resume,
                end: end.clone(),
            })
        };
        let (batches, ended) = upload(&start, beginning());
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
