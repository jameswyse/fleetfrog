use std::collections::BTreeSet;
use std::io;

use serde_json::{Value, json};

use super::{claude, codex};
use crate::protocol::wire_fixtures::MESSAGES;

const CODEX: &str = include_str!("../../tests/fixtures/codex.jsonl");
const CLAUDE: &str = include_str!("../../tests/fixtures/claude-code.jsonl");

fn rows(text: &str) -> impl Iterator<Item = Value> {
    text.lines().map(|line| serde_json::from_str(line).unwrap())
}

fn recorded() -> io::Result<Vec<Value>> {
    let mut events = Vec::new();
    let mut transcript = codex::Transcript::default();
    let message = |role: &str| {
        json!({"type":"response_item","payload":{
            "type":"message","role":role,"content":[{"type":"input_text","text":"Pears"}]
        }})
    };
    let settings = json!({"type":"event_msg","payload":{
        "type":"thread_settings_applied","thread_settings":{"service_tier":"priority"}
    }});
    let counts = json!({"input_tokens":4,"output_tokens":2,"cache_write_input_tokens":1});
    let usage = json!({"type":"event_msg","payload":{
        "type":"token_count","info":{"total_token_usage":counts,"last_token_usage":counts}
    }});
    let later = [message("developer"), message("system"), settings, usage];
    for row in rows(CODEX).chain(later) {
        transcript.visit(Some(row), |event| {
            events.push(event);
            Ok(())
        })?;
    }

    let mut transcript = claude::Transcript::default();
    let reply = json!({"type":"assistant","message":{
        "role":"assistant","content":"Plums","usage":{
            "input_tokens":3,"output_tokens":9,"speed":"fast",
            "cache_creation":{"ephemeral_1h_input_tokens":5}
        }
    }});
    for row in rows(CLAUDE).chain([reply]) {
        transcript.visit(Some(row), true, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn add_fields(value: &Value, path: &str, fields: &mut BTreeSet<String>) {
    for (key, field) in value.as_object().into_iter().flatten() {
        let path = format!("{path}.{key}");
        add_fields(field, &path, fields);
        fields.insert(path);
    }
}

fn fields_by_kind(events: impl IntoIterator<Item = Value>) -> BTreeSet<String> {
    let mut fields = BTreeSet::new();
    for event in events {
        add_fields(&event, event["kind"].as_str().unwrap(), &mut fields);
    }
    fields
}

#[test]
fn recorded_events_have_the_fields_the_hub_reads() {
    let examples = MESSAGES["HistoryBatch"]
        .payload
        .iter()
        .flat_map(|batch| batch["pieces"].as_array().unwrap())
        .map(|piece| serde_json::from_str(piece.as_str().unwrap()).unwrap());

    assert_eq!(
        fields_by_kind(recorded().unwrap()),
        fields_by_kind(examples)
    );
}
