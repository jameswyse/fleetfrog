use std::io;

use serde_json::{Value, json};

use super::content::{clean, content, identifier, tokens};
use crate::time::Utc;

pub(super) fn working_directories(row: &Value) -> impl Iterator<Item = &Value> {
    let message = matches!(row["type"].as_str(), Some("user" | "assistant"));
    [
        ("cwd", message),
        ("relocatedCwd", row["type"] == "relocated"),
    ]
    .into_iter()
    .filter_map(move |(field, required)| {
        if required {
            Some(&row[field])
        } else {
            row.get(field)
        }
    })
}

pub(super) fn allowed(
    row: &Value,
    id: &str,
    permitted: &impl Fn(&str) -> io::Result<bool>,
) -> io::Result<bool> {
    let message = matches!(row["type"].as_str(), Some("user" | "assistant"));
    if !row.is_object()
        || ((message || row.get("sessionId").is_some()) && row["sessionId"] != id)
        || !matches!(row["isSidechain"], Value::Null | Value::Bool(false))
        || [
            "agentId",
            "parentToolUseID",
            "parent_tool_use_id",
            "forkedFrom",
            "forkedFromId",
        ]
        .iter()
        .any(|key| !row[*key].is_null())
        || row["data"]["type"] == "agent_progress"
        || !row["toolUseResult"]["agentId"].is_null()
    {
        return Ok(false);
    }
    let Some(blocks) = row["message"]["content"].as_array() else {
        return Ok(true);
    };
    for block in blocks {
        if block["type"] != "tool_use" {
            continue;
        }
        let Some(cwd) = row["cwd"].as_str() else {
            return Ok(false);
        };
        let name = block["name"].as_str();
        if matches!(name, Some("Agent" | "Task")) {
            return Ok(false);
        }
        let input = &block["input"];
        let mut keys = vec!["workdir", "cwd", "working_directory", "workingDirectory"];
        match name {
            Some("Read" | "Write" | "Edit" | "MultiEdit") => keys.push("file_path"),
            Some("Glob" | "Grep" | "LS") => keys.push("path"),
            Some("NotebookEdit") => keys.push("notebook_path"),
            _ => (),
        }
        for key in keys {
            if let Some(value) = input.get(key) {
                let Some(dir) = value.as_str() else {
                    return Ok(false);
                };
                if dir.starts_with('~')
                    || !permitted(&std::path::Path::new(cwd).join(dir).to_string_lossy())?
                {
                    return Ok(false);
                }
            }
        }
    }
    Ok(true)
}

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
    let fields = [
        (usage, "input_tokens"),
        (usage, "cache_read_input_tokens"),
        (usage, "cache_creation_input_tokens"),
        (usage, "output_tokens"),
        (&usage["output_tokens_details"], "thinking_tokens"),
    ];
    let counts = fields.map(|(row, key)| tokens(row, key));
    let invalid = fields
        .into_iter()
        .zip(counts)
        .any(|((row, key), count)| !row[key].is_null() && count.is_none());
    let [uncached, cached, cache_write, output, reasoning] =
        if invalid { [None; 5] } else { counts };
    let mut claude = json!({
        "message":identifier(&row["message"]["id"]),
        "uncached":uncached,
        "cached":cached,
        "cacheWrite":cache_write,
        "output":output,
        "reasoning":reasoning
    });
    if let Some(index) = advisor {
        claude["advisor"] = json!(index);
    }
    json!({
        "kind":"usage",
        "request":identifier(&row["requestId"]),
        "claude":claude,
        "last":null,
        "total":null,
    })
}

#[derive(Default)]
pub(super) struct Transcript {
    started: bool,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: &Value,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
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
            let cwd = row["cwd"].as_str().ok_or(io::ErrorKind::InvalidData)?;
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
        if role == "assistant" && usage.is_object() {
            send(observation(row, usage, None), model)?;
            if let Some(iterations) = usage["iterations"].as_array() {
                for (index, iteration) in iterations.iter().enumerate() {
                    if iteration["type"] == "advisor_message" && iteration["model"] != "<synthetic>"
                    {
                        send(
                            observation(row, iteration, Some(index)),
                            identifier(&iteration["model"]),
                        )?;
                    }
                }
            }
        }
        Ok(())
    }
}
