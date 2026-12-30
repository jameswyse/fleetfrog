use std::io;

use serde_json::{Value, json};

use super::opencode_database::{Messages, example};
use super::{antigravity, claude, codex, deepseek, kimi, opencode, pi, zcode, zcode_database};
use crate::test_support::Sandbox;

const CODEX: &str = include_str!("../../tests/fixtures/codex.jsonl");
const CLAUDE: &str = include_str!("../../tests/fixtures/claude-code.jsonl");
const PI: &str = include_str!("../../tests/fixtures/activity/pi.jsonl");
const KIMI: &str = include_str!("../../tests/fixtures/activity/kimi-code.jsonl");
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
    let record =
        json!({"type":"token_usage_record","payload":{"response_id":"resp_1","usage":counts}});
    let later = [
        message("developer"),
        message("system"),
        settings("default"),
        usage.clone(),
        settings("ultrafast"),
        record,
        usage,
    ];
    let mut transcript = codex::Transcript::default();
    let mut events = Vec::new();
    for row in rows(CODEX).chain(later) {
        transcript.visit(Some(&row), |event| {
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
    let queued = json!({"type":"attachment","timestamp":"2026-12-20T10:03:00.000Z","attachment":{
        "type":"queued_command","commandMode":"prompt","prompt":"Count the plums too."
    }});
    let summary = json!({"type":"user","timestamp":"2026-12-20T10:04:00.000Z","isCompactSummary":true,
        "message":{"role":"user","content":"The mango is on row 42."}
    });
    let mut transcript = claude::Transcript::default();
    let mut events = Vec::new();
    for row in rows(CLAUDE).chain([reply, queued, summary]) {
        transcript.visit(Some(&row), true, None, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_deepseek() -> io::Result<Vec<Value>> {
    let session = "0f8fad5b-d9cb-469f-a165-70867728950e";
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/deepseek.jsonl");
    let mut transcript = deepseek::Transcript::default();
    let mut events = Vec::new();
    for row in rows(&std::fs::read_to_string(path)?) {
        transcript.visit(Some(&row), session, path, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_pi() -> io::Result<Vec<Value>> {
    let mut transcript = pi::Transcript::default();
    let mut events = Vec::new();
    for row in rows(PI) {
        transcript.visit(Some(&row), "pi.jsonl", |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_kimi() -> io::Result<Vec<Value>> {
    let mut transcript = kimi::Transcript::default();
    let mut events = Vec::new();
    for row in rows(KIMI) {
        transcript.visit(Some(&row), |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_opencode() -> io::Result<Vec<Value>> {
    let home = Sandbox::new();
    let file = example(&home);
    let session = file.opencode().unwrap();
    let mut transcript = opencode::Transcript::default();
    let mut messages = Messages::open(session, 0, None, false)?;
    let mut events = Vec::new();
    while let Some(message) = messages.next()? {
        transcript.visit(message.seq + 1, &message.row, session, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_zcode() -> io::Result<Vec<Value>> {
    let home = Sandbox::new();
    let file = zcode_database::example(&home);
    let session = file.zcode().unwrap();
    let mut transcript = zcode::Transcript::default();
    let mut messages = zcode_database::Messages::open(session, 0, false)?;
    let mut events = Vec::new();
    while let Some(row) = messages.next()? {
        transcript.visit(&row, session, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

fn read_antigravity() -> io::Result<Vec<Value>> {
    let home = Sandbox::new();
    let file = antigravity::example(&home);
    let mut transcript = antigravity::Transcript::default();
    let mut conversation = antigravity::Conversation::read(&file.path, &transcript)?;
    let mut events = Vec::new();
    for row in rows(&std::fs::read_to_string(&file.path)?) {
        transcript.visit(Some(&row), &mut conversation, &file, |event| {
            events.push(event);
            Ok(())
        })?;
    }
    Ok(events)
}

#[test]
fn readers_record_the_events_the_hub_is_tested_with() {
    let examples: Value = serde_json::from_str(EXAMPLES).unwrap();
    assert_eq!(json!(read_zcode().unwrap()), examples["zcode"]);
    assert_eq!(json!(read_codex().unwrap()), examples["codex"]);
    assert_eq!(json!(read_deepseek().unwrap()), examples["deepseek"]);
    assert_eq!(json!(read_pi().unwrap()), examples["pi"]);
    assert_eq!(json!(read_opencode().unwrap()), examples["opencode"]);
    assert_eq!(json!(read_kimi().unwrap()), examples["kimi-code"]);
    assert_eq!(json!(read_antigravity().unwrap()), examples["antigravity"]);
    assert_eq!(json!(read_claude().unwrap()), examples["claude-code"]);
}

#[test]
fn deepseek_counts_each_attempt_once_and_leaves_invalid_reports_unresolved() {
    let session = "0f8fad5b-d9cb-469f-a165-70867728950e";
    let sample = |input| json!({"type":"chunk","chunk":{"type":"usage","usage":{"inputTokens":input,"outputTokens":50}}});
    let logs = [
        json!({"type":"session","version":4,"id":session}),
        json!({"type":"assistant/attempt","seq":1,"data":{"stream":[sample(20),sample(900)]}}),
        json!({"type":"assistant/message","seq":2,"data":{"message":{"id":"reply"},"usage":{"inputTokens":100,"outputTokens":20},"stream":[sample(10)]}}),
        json!({"type":"assistant/message","seq":3,"data":{"message":{"id":"interrupted"},"stream":[sample(60)]}}),
        json!({"type":"assistant/message","seq":4,"data":{"message":{"id":"bad-cache"},"usage":{"inputTokens":10,"outputTokens":2,"cacheReadTokens":-5}}}),
        json!({"type":"assistant/message","seq":5,"data":{"message":{"id":"bad-total"},"usage":{"inputTokens":10,"outputTokens":2,"totalTokens":99}}}),
    ];
    let mut transcript = deepseek::Transcript::default();
    let mut reports = Vec::new();
    for row in logs {
        transcript
            .visit(Some(&row), session, "", |event| {
                if event["kind"] == "usage" {
                    reports.push(event["response"].clone());
                }
                Ok(())
            })
            .unwrap();
    }
    assert_eq!(reports.len(), 5);
    assert!(reports[0]["message"].is_string());
    assert_ne!(reports[0]["message"], reports[1]["message"]);
    assert_eq!(reports[0]["uncached"], 900);
    assert_eq!(reports[0]["output"], 50);
    assert_eq!(reports[1]["uncached"], 100);
    assert_eq!(reports[1]["output"], 20);
    assert_eq!(reports[2]["uncached"], 60);
    assert!(reports[3]["uncached"].is_null());
    assert!(reports[4]["uncached"].is_null());
}
