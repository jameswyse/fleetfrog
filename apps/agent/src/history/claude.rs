use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, content, identifier, tokens};
use crate::time::Utc;

fn attachment(block: &Value) -> bool {
    let source = &block["source"];
    let present = |key: &str| source[key].as_str().is_some_and(|s| !s.trim().is_empty());
    match (block["type"].as_str(), source["type"].as_str()) {
        (Some("image"), Some("base64")) => {
            matches!(
                source["media_type"].as_str(),
                Some("image/jpeg" | "image/png" | "image/gif" | "image/webp")
            ) && present("data")
        }
        (Some("document"), Some("base64")) => {
            source["media_type"] == "application/pdf" && present("data")
        }
        (Some("document"), Some("text")) => source["media_type"] == "text/plain" && present("data"),
        (Some("document"), Some("content")) => {
            present("content")
                || source["content"].as_array().is_some_and(|items| {
                    items.iter().any(|item| match item["type"].as_str() {
                        Some("text") => item["text"].is_string(),
                        Some("image") => attachment(item),
                        _ => false,
                    })
                })
        }
        (Some("image" | "document"), Some("url")) => present("url"),
        (Some("image" | "document"), Some("file")) => present("file_id"),
        _ => false,
    }
}

fn block_event(role: &str, block: &Value) -> Option<Value> {
    match block["type"].as_str()? {
        "text" => Some(json!({"kind":role, "body":clean(block["text"].as_str()?)})),
        "tool_use" if role == "assistant" && block["input"].is_object() => Some(json!({
            "kind":"call",
            "name":identifier(&block["name"])?,
            "call":identifier(&block["id"])?,
            "body":clean(&block["input"].to_string())
        })),
        "tool_result" if role == "user" => {
            let result = &block["content"];
            let body = content(result).or_else(|| {
                result
                    .as_array()?
                    .iter()
                    .any(attachment)
                    .then(|| "[omitted]".to_owned())
            })?;
            Some(json!({"kind":"result","call":identifier(&block["tool_use_id"])?,"body":body}))
        }
        _ => None,
    }
}

fn observation(row: &Value, usage: &Value, advisor: Option<usize>) -> Value {
    let creation = &usage["cache_creation"];
    let fields = [
        (usage, "input_tokens"),
        (usage, "cache_read_input_tokens"),
        (usage, "cache_creation_input_tokens"),
        (usage, "output_tokens"),
        (&usage["output_tokens_details"], "thinking_tokens"),
        (creation, "ephemeral_1h_input_tokens"),
    ];
    let counts = fields.map(|(row, key)| tokens(row, key));
    let invalid = fields
        .into_iter()
        .zip(counts)
        .any(|((row, key), count)| !row[key].is_null() && count.is_none());
    let [
        uncached,
        cached,
        cache_write,
        output,
        reasoning,
        cache_write_hour,
    ] = if invalid { [None; 6] } else { counts };
    let mut claude = json!({
        "message":identifier(&row["message"]["id"]),
        "uncached":uncached,
        "cached":cached,
        "cacheWrite":cache_write,
        "output":output,
        "reasoning":reasoning
    });
    if creation.get("ephemeral_1h_input_tokens").is_some() {
        claude["cacheWriteHour"] = json!(cache_write_hour);
    }
    if let Some(index) = advisor {
        claude["advisor"] = json!(index);
    }
    let mut event = json!({
        "kind":"usage",
        "request":identifier(&row["requestId"]),
        "claude":claude,
        "last":null,
        "total":null,
    });
    if let Some(speed) = usage.get("speed") {
        let known = speed
            .as_str()
            .filter(|speed| matches!(*speed, "standard" | "fast"));
        event["speed"] = json!(known);
    }
    event
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<Value>,
        main: bool,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let Some(row) = row else {
            return if self.started {
                emit(json!({"kind":"gap","at":null,"model":null,"turn":null}))
            } else {
                Ok(())
            };
        };
        let recorded_by_subagent = main && row["isSidechain"] == true && row["agentId"].is_string();
        if recorded_by_subagent {
            return Ok(());
        }
        let Some(role @ ("user" | "assistant")) = row["type"].as_str() else {
            return Ok(());
        };
        let at = row["timestamp"].as_str().and_then(Utc::parse);
        let mut send = |mut event: Value, model: Option<&str>| {
            event["at"] = json!(at);
            event["model"] = json!(model);
            event["turn"] = Value::Null;
            emit(event)
        };

        if !self.started {
            let cwd = row["cwd"].as_str().unwrap_or_default();
            send(json!({"kind":"session", "body":clean(cwd)}), None)?;
            self.started = true;
        }
        let message = &row["message"];
        if row["isMeta"] == true || message["role"] != role || message["model"] == "<synthetic>" {
            return send(json!({"kind":"gap"}), None);
        }
        let model = identifier(&message["model"]);
        match &message["content"] {
            Value::String(text) => send(json!({"kind":role,"body":clean(text)}), model)?,
            Value::Array(blocks) if !blocks.is_empty() => {
                for block in blocks {
                    send(
                        block_event(role, block).unwrap_or_else(|| json!({"kind":"gap"})),
                        model,
                    )?;
                }
            }
            _ => send(json!({"kind":"gap"}), model)?,
        }

        let usage = &message["usage"];
        let copied_from_fork = !row["forkedFrom"].is_null();
        if role == "assistant" && usage.is_object() && !copied_from_fork {
            send(observation(&row, usage, None), model)?;
            if let Some(iterations) = usage["iterations"].as_array() {
                for (index, iteration) in iterations.iter().enumerate() {
                    if iteration["type"] == "advisor_message" && iteration["model"] != "<synthetic>"
                    {
                        send(
                            observation(&row, iteration, Some(index)),
                            identifier(&iteration["model"]),
                        )?;
                    }
                }
            }
        }
        Ok(())
    }
}
