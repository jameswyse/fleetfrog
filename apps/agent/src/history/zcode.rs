use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{call_id, clean, identifier, instant, tokens};
use super::zcode_database::Session;
use crate::sha256_hex;
use crate::time::Utc;

pub(super) fn parts(row: &Value) -> impl Iterator<Item = &Value> {
    row["parts"].as_array().into_iter().flatten()
}

pub(super) fn tools(row: &Value) -> impl Iterator<Item = &Value> {
    parts(row).filter(|part| part["type"] == "tool")
}

pub(super) fn tool_call(tool: &Value) -> Option<String> {
    call_id(&tool["callID"], "zcode")
}

pub(super) fn compaction(row: &Value) -> bool {
    row["semantics"]["kind"] == "compact_summary" || row["summary"] == true
}

fn model(row: &Value) -> Option<String> {
    let provider = identifier(&row["providerId"])?;
    let id = identifier(&row["modelId"])?;
    let name = match provider {
        "zai-api"
        | "builtin:zai"
        | "account:zai-start-plan"
        | "account:zai-individual-coding-plan"
        | "account:zai-team-coding-plan"
        | "builtin:zai-coding-plan" => format!("zai/{}", id.to_ascii_lowercase()),
        "anthropic" | "openai" | "xai" | "fireworks-ai" => id.to_owned(),
        _ => format!("{provider}/{id}"),
    };
    identifier(&json!(name)).map(str::to_owned)
}

fn usage(row: &Value) -> Option<Value> {
    let counts = &row["tokens"];
    let input = tokens(counts, "input");
    let output = tokens(counts, "output");
    if input.unwrap_or(0) == 0 && output.unwrap_or(0) == 0 {
        return None;
    }
    let cached = tokens(&counts["cache"], "read");
    let write = tokens(&counts["cache"], "write");
    let uncached = input.and_then(|n| n.checked_sub(cached? + write?));
    let background = row["role"] == "background" || compaction(row);
    let identity = if row["role"] == "background" {
        row["id"].clone()
    } else {
        json!([
            row["time"]["created"],
            row["time"]["completed"],
            row["providerId"],
            row["modelId"],
            input,
            output
        ])
    };
    let mut event = json!({"kind":"usage", "request":null, "last":null, "total":null,
        "response":{"message":format!("zcode:{}",sha256_hex(identity.to_string().as_bytes())),
        "uncached":uncached,"cached":cached,"cacheWrite":write,"output":output,
        "reasoning":tokens(counts,"reasoning")}});
    if background {
        event["background"] = json!(true);
    }
    Some(event)
}

fn text(part: &Value) -> Option<&str> {
    (part["type"] == "text" && part["ignored"] != true)
        .then(|| part["text"].as_str())
        .flatten()
}

fn prompt(row: &Value) -> Option<Value> {
    let workflow = row["source"] == "workflow_launch";
    let synthetic = !workflow
        && (row["synthetic"] == true
            || !row["source"].is_null()
            || !matches!(
                row["semantics"]["kind"].as_str(),
                None | Some("user_prompt" | "slash_command")
            ));
    if row["visibility"] == "model-only"
        || row["semantics"]["transcriptVisibility"] == "hidden"
        || parts(row).any(|part| part["type"] == "compaction")
    {
        return None;
    }
    let body = parts(row)
        .filter(|part| workflow || synthetic || part["synthetic"] != true)
        .filter_map(text)
        .collect::<Vec<_>>()
        .join("\n");
    if body.is_empty() {
        return (!synthetic).then(|| json!({"kind":"gap"}));
    }
    let kind = if synthetic { "developer" } else { "user" };
    Some(json!({"kind":kind, "body":clean(&body)}))
}

fn call(tool: &Value) -> Value {
    match (tool_call(tool), identifier(&tool["tool"])) {
        (Some(call), Some(name)) => {
            json!({"kind":"call","call":call,"name":name,"body":clean(&tool["input"].to_string())})
        }
        _ => json!({"kind":"gap"}),
    }
}

fn result(tool: &Value) -> Option<Value> {
    let body = match tool["status"].as_str()? {
        "completed" => &tool["output"],
        "error" => &tool["error"],
        _ => return None,
    };
    Some(
        json!({"kind":"result","call":tool_call(tool)?,"body":clean(body.as_str().unwrap_or("[omitted]"))}),
    )
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: &Value,
        session: &Session,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let created = instant(&row["time"]["created"]);
        let completed = instant(&row["time"]["completed"]);
        let model = model(row);
        let model = model.as_deref();
        let mut send = |mut event: Value, at: Option<Utc>, model: Option<&str>| {
            if !self.started {
                let mut header = json!({"kind":"session","body":session.origin.folder.as_deref().unwrap_or_default(),
                    "at":instant(&json!(session.created)),"model":null,"turn":null});
                if let Some(title) = &session.title {
                    header["sourceTitle"] = json!(clean(title));
                }
                emit(header)?;
                self.started = true;
            }
            event["at"] = json!(at);
            event["model"] = json!(model);
            event["turn"] = Value::Null;
            emit(event)
        };

        let mut report = usage(row);
        if compaction(row) {
            let summary = row["summary"]["body"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| parts(row).filter_map(text).collect::<Vec<_>>().join("\n"));
            send(
                json!({"kind":"compaction","body":clean(&summary)}),
                created,
                None,
            )?;
        } else if row["role"] == "user" {
            return match prompt(row) {
                Some(event) => send(event, created, None),
                None => Ok(()),
            };
        } else if row["semantics"]["kind"] == "timeline_event" {
            return Ok(());
        } else if row["role"] == "assistant" {
            let mut reply = String::new();
            let mut at = None;
            for part in parts(row) {
                if let Some(body) = text(part).filter(|_| part["synthetic"] != true) {
                    reply.push_str(body);
                    at = instant(&part["time"]["end"]);
                } else if part["type"] == "tool" {
                    if !reply.is_empty() {
                        send(
                            json!({"kind":"assistant","body":clean(&reply)}),
                            at.or(created),
                            model,
                        )?;
                        reply.clear();
                    }
                    if let Some(event) = report.take() {
                        send(event, instant(&part["time"]["start"]).or(created), model)?;
                    }
                    send(
                        call(part),
                        instant(&part["time"]["start"]).or(created),
                        model,
                    )?;
                }
            }
            if !reply.is_empty() {
                send(
                    json!({"kind":"assistant","body":clean(&reply)}),
                    at.or(completed).or(created),
                    model,
                )?;
            }
        } else if row["role"] != "background" {
            return send(json!({"kind":"gap"}), created, None);
        }
        if let Some(event) = report {
            send(event, completed.or(created), model)?;
        }
        let mut results: Vec<_> = tools(row)
            .filter_map(|tool| Some((instant(&tool["time"]["end"]), result(tool)?)))
            .collect();
        results.sort_by_key(|(at, _)| *at);
        results
            .into_iter()
            .try_for_each(|(at, event)| send(event, at, None))
    }
}
