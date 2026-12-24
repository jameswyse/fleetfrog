use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{call_id, clean, content, identifier, instant, tokens};
use super::opencode_database::{Session, session_key};
use super::origin;
use crate::protocol::HistoryOrigin;
use crate::sha256_hex;
use crate::time::Utc;

const DIRECT_PROVIDERS: [&str; 4] = ["anthropic", "fireworks-ai", "openai", "xai"];
const CLAUDE_CODE_PROVIDER: &str = "claude-agent";

pub(super) fn origin(session: &Session) -> HistoryOrigin {
    HistoryOrigin {
        folder: origin::folder(&json!(session.folder)),
        repository: None,
        parent: session.parent.as_deref().map(session_key),
        forked_from: session.forked_from.as_deref().map(session_key),
    }
}

fn title(session: &Session) -> Option<&str> {
    session.title.as_deref().filter(|title| {
        !title.is_empty()
            && !["New session - ", "Child session - "]
                .iter()
                .any(|placeholder| title.starts_with(placeholder))
    })
}

pub(super) fn created(data: &Value) -> Option<Utc> {
    instant(&data["time"]["created"])
}

pub(super) fn tools(data: &Value) -> impl Iterator<Item = &Value> {
    data["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "tool")
}

pub(super) fn answered_at(data: &Value) -> Option<Utc> {
    let time = &data["time"];

    instant(&time["streamed"])
        .or_else(|| {
            tools(data)
                .filter_map(|tool| instant(&tool["time"]["ran"]))
                .min()
        })
        .or_else(|| instant(&time["completed"]))
        .or_else(|| instant(&time["created"]))
}

pub(super) fn tool_call(tool: &Value) -> Option<String> {
    call_id(&tool["id"], "opencode")
}

fn model(model: &Value) -> Option<String> {
    let provider = identifier(&model["providerID"])?;
    let id = identifier(&model["id"])?;

    if DIRECT_PROVIDERS.contains(&provider) {
        Some(id.to_owned())
    } else {
        identifier(&json!(format!("{provider}/{id}"))).map(str::to_owned)
    }
}

fn usage(end: u64, data: &Value) -> Value {
    let counts = &data["tokens"];
    let reasoning = tokens(counts, "reasoning");
    let model = &data["model"];
    let recorded = json!([
        end,
        data["time"]["created"],
        data["time"]["streamed"],
        data["time"]["completed"],
        model["providerID"],
        model["id"],
        counts["input"],
        counts["output"]
    ]);

    json!({
        "kind":"usage","request":null,"last":null,"total":null,
        "response":{
            "message":format!("opencode:{}", sha256_hex(recorded.to_string().as_bytes())),
            "uncached":tokens(counts,"input"),
            "cached":tokens(&counts["cache"],"read"),
            "cacheWrite":tokens(&counts["cache"],"write"),
            "output":tokens(counts,"output").map(|output| output + reasoning.unwrap_or(0)),
            "reasoning":reasoning
        }
    })
}

fn prompt(data: &Value) -> Value {
    let text = data["text"].as_str().filter(|text| !text.is_empty());
    let files = data["files"].as_array().map_or(0, Vec::len);
    let parts: Vec<&str> = text
        .into_iter()
        .chain(std::iter::repeat_n("[omitted]", files))
        .collect();

    if parts.is_empty() {
        json!({"kind":"gap"})
    } else {
        json!({"kind":"user","body":clean(&parts.join("\n"))})
    }
}

fn call(tool: &Value) -> Value {
    let input = &tool["state"]["input"];
    let body = input
        .as_str()
        .map_or_else(|| input.to_string(), str::to_owned);

    match (tool_call(tool), identifier(&tool["name"])) {
        (Some(call), Some(name)) => {
            json!({"kind":"call","call":call,"name":name,"body":clean(&body)})
        }
        _ => json!({"kind":"gap"}),
    }
}

fn result(tool: &Value) -> Option<Value> {
    let state = &tool["state"];
    let output = content(&state["content"]);
    let body = match state["status"].as_str()? {
        "completed" => output.unwrap_or_else(|| "[omitted]".to_owned()),
        "error" => {
            let message = state["error"]["message"].as_str().map(clean);
            let parts: Vec<String> = output.into_iter().chain(message).collect();

            parts.join("\n")
        }
        _ => return None,
    };

    Some(match tool_call(tool) {
        Some(call) => json!({"kind":"result","call":call,"body":body}),
        None => json!({"kind":"gap"}),
    })
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    pub rows: u64,
    started: bool,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        end: u64,
        row: &Value,
        session: &Session,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        self.rows += 1;

        let data = &row["data"];
        let at = created(data);
        let counts_in_original = session.original_is_held
            && at
                .zip(session.copied_before)
                .is_some_and(|(at, forked)| at < forked);
        let mut send = |mut event: Value, at: Option<Utc>, model: Option<&str>| {
            if !self.started {
                let mut header = json!({
                    "kind":"session","body":clean(&session.folder),"at":at,"model":null,"turn":null
                });

                if let Some(title) = title(session) {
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
        let model = model(&data["model"]);
        let model = model.as_deref();
        let has_usage = data["tokens"].is_object()
            && !counts_in_original
            && data["model"]["providerID"] != CLAUDE_CODE_PROVIDER;

        match row["type"].as_str() {
            Some("user") => send(prompt(data), at, None),
            Some("synthetic" | "skill") => match data["text"].as_str() {
                Some("") => Ok(()),
                Some(text) => send(json!({"kind":"developer","body":clean(text)}), at, None),
                None => send(json!({"kind":"gap"}), at, None),
            },
            Some("compaction") => {
                if data["status"] == "completed" {
                    let summary = data["summary"].as_str().unwrap_or("[omitted]");

                    send(json!({"kind":"compaction","body":clean(summary)}), at, None)?;
                }
                if has_usage {
                    let mut usage = usage(end, data);

                    usage["background"] = json!(true);
                    send(usage, at, model)?;
                }
                Ok(())
            }
            Some("assistant") if data["content"].is_array() => {
                let at = answered_at(data);

                for text in data["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|part| part["type"] == "text")
                    .filter_map(|part| part["text"].as_str())
                    .filter(|text| !text.is_empty())
                {
                    send(json!({"kind":"assistant","body":clean(text)}), at, model)?;
                }
                if has_usage {
                    send(usage(end, data), at, model)?;
                }
                for tool in tools(data) {
                    send(call(tool), at, model)?;
                }

                let mut results: Vec<_> = tools(data)
                    .filter_map(|tool| Some((instant(&tool["time"]["completed"]), result(tool)?)))
                    .collect();

                results.sort_by_key(|(at, _)| *at);
                results
                    .into_iter()
                    .try_for_each(|(at, result)| send(result, at, None))
            }
            Some("assistant") => send(json!({"kind":"gap"}), at, None),
            _ => Ok(()),
        }
    }
}
