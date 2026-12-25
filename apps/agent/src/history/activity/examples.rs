use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use super::super::sources::{SessionFile, Source, session_file};
use super::super::transcript::{Checkpoint, EventForm, Reading, read};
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
            let (facts, _) = facts_from(&file, &Checkpoint::start(tool, EventForm::Extended), None);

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
