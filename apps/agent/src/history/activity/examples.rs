use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::super::grok;
use super::super::sources::{SessionFile, session_file};
use super::super::transcript::{Checkpoint, read_with_activity};
use crate::protocol::{ActivityPosition, HistoryTool, Recording};
use crate::test_support::Sandbox;

const RECORDED: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/protocol/src/domain/sessionActivity.recorded.json"
);

const TOOLS: [HistoryTool; 4] = [
    HistoryTool::Codex,
    HistoryTool::ClaudeCode,
    HistoryTool::Deepseek,
    HistoryTool::GrokBuild,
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
    let log = fixture(&format!("{}.jsonl", name(tool)));

    if tool == HistoryTool::GrokBuild {
        let agent = "agent-11111111-1111-4111-8111-111111111111";
        let project = PathBuf::from(home.path("projects/orchard"));
        let transcripts = project.join("agent-transcripts").join(agent);
        let store = project.join("sdk-agent-store/store");

        std::fs::create_dir_all(&transcripts).unwrap();
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(transcripts.join(format!("{agent}.jsonl")), log).unwrap();
        Connection::open(store.join("index.db"))
            .unwrap()
            .execute_batch(&fixture("grok-build.sql"))
            .unwrap();
        return grok::list(Path::new(&home.path("projects"))).remove(0);
    }

    let path = PathBuf::from(home.path(&format!("{}.jsonl", name(tool))));
    let recording = Recording {
        session: "0f8fad5b-d9cb-469f-a165-70867728950e".to_owned(),
        subagent: None,
    };

    std::fs::write(&path, log).unwrap();
    session_file(path, tool, recording, None).unwrap()
}

fn facts_from(
    file: &SessionFile,
    from: &Checkpoint,
    until: Option<u64>,
) -> (Vec<Value>, Checkpoint) {
    let mut facts = Vec::new();
    let end = read_with_activity(
        file,
        from,
        until,
        || false,
        |_| Ok(()),
        |fact, _: &ActivityPosition| {
            facts.push(fact);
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
            let (facts, _) = facts_from(&file, &Checkpoint::start(tool), None);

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
fn stopping_after_any_row_and_saving_the_checkpoint_changes_nothing() {
    let home = Sandbox::new();

    for tool in [
        HistoryTool::Codex,
        HistoryTool::ClaudeCode,
        HistoryTool::Deepseek,
    ] {
        let file = file(tool, &home);
        let (whole, end) = facts_from(&file, &Checkpoint::start(tool), None);
        let text = std::fs::read_to_string(&file.path).unwrap();
        let mut offset = 0;

        for line in text.split_inclusive('\n') {
            offset += line.len() as u64;

            let (mut facts, stopped) = facts_from(&file, &Checkpoint::start(tool), Some(offset));
            let saved = serde_json::from_str(&serde_json::to_string(&stopped).unwrap()).unwrap();
            let (rest, resumed) = facts_from(&file, &saved, None);

            facts.extend(rest);
            assert_eq!(facts, whole);
            assert_eq!(resumed.activity, end.activity);
        }
    }
}
