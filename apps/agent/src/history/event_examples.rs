use std::io;

use serde_json::{Value, json};

use super::{claude, codex};

const CODEX: &str = include_str!("../../tests/fixtures/codex.jsonl");
const CLAUDE: &str = include_str!("../../tests/fixtures/claude-code.jsonl");
const EXAMPLES: &str =
    include_str!("../../../../packages/protocol/src/domain/history.recorded.json");

fn rows(text: &str) -> impl Iterator<Item = Value> {
    text.lines().map(|line| serde_json::from_str(line).unwrap())
}

fn read_codex() -> io::Result<Vec<Value>> {
    let message = |role: &str| {
        json!({"type":"response_item","payload":{
            "type":"message","role":role,"content":[{"type":"input_text","text":"Pears"}]
        }})
    };
    let settings = |tier: &str| {
        json!({"type":"event_msg","payload":{
            "type":"thread_settings_applied","thread_settings":{"service_tier":tier}
        }})
    };
    let counts = json!({"input_tokens":4,"output_tokens":2,"cache_write_input_tokens":1});
    let usage = json!({"type":"event_msg","payload":{
        "type":"token_count","info":{"total_token_usage":counts,"last_token_usage":counts}
    }});
    let later = [
        message("developer"),
        message("system"),
        settings("default"),
        usage.clone(),
        settings("ultrafast"),
        usage,
    ];
    let mut transcript = codex::Transcript::default();
    let mut events = Vec::new();
    for row in rows(CODEX).chain(later) {
        transcript.visit(Some(row), |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_claude() -> io::Result<Vec<Value>> {
    let reply = json!({"type":"assistant","message":{
        "role":"assistant","content":"Plums","usage":{
            "input_tokens":3,"output_tokens":9,"speed":"fast",
            "cache_creation":{"ephemeral_1h_input_tokens":5}
        }
    }});
    let mut transcript = claude::Transcript::default();
    let mut events = Vec::new();
    for row in rows(CLAUDE).chain([reply]) {
        transcript.visit(Some(row), true, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

#[test]
fn readers_record_the_events_the_hub_is_tested_with() {
    let recorded = json!({
        "codex": read_codex().unwrap(),
        "claude-code": read_claude().unwrap(),
    });
    let examples: Value = serde_json::from_str(EXAMPLES).unwrap();

    assert_eq!(
        recorded,
        examples,
        "{}",
        serde_json::to_string_pretty(&recorded).unwrap()
    );
}
