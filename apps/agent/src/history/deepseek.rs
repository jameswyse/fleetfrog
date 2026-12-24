use std::fmt::Write;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, identifier, tokens};
use super::transcript::{open, read_line};
use crate::config::is_uuid;
use crate::protocol::Recording;
use crate::time::Utc;

fn recording_key(segment: &str) -> String {
    if is_uuid(segment) && !segment.bytes().any(|b| b.is_ascii_uppercase()) {
        return segment.to_owned();
    }
    let hash = crate::sha256_hex(format!("fleetfrog:dsh:{segment}").as_bytes());
    let variant = 8 | (hash.as_bytes()[16] as char).to_digit(16).unwrap() & 3;
    format!(
        "{}-{}-8{}-{variant:x}{}-{}",
        &hash[..8],
        &hash[8..12],
        &hash[13..16],
        &hash[17..20],
        &hash[20..32]
    )
}

pub(super) fn session_key(value: &Value) -> Option<String> {
    let id = value.as_str().filter(|s| !s.is_empty() && s.len() <= 255)?;
    let mut segment = String::new();
    for unit in id.encode_utf16() {
        if let Ok(byte) = u8::try_from(unit)
            && (byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            && !matches!(id, "." | "..")
        {
            segment.push(char::from(byte));
        } else {
            write!(segment, "~{unit:04X}").unwrap();
        }
    }
    Some(recording_key(&segment))
}

pub(super) fn recording(relative: &Path) -> Option<Recording> {
    let mut parts = relative.iter();
    parts.next()?;
    let id = parts.next()?.to_str()?;
    let name = parts.next()?.to_str()?;
    (parts.next().is_none() && matches!(name, "session.v4.jsonl" | "session.v4.jsonl.zstd")).then(
        || Recording {
            session: recording_key(id),
            subagent: None,
        },
    )
}

fn seed_end(path: &str) -> io::Result<u64> {
    let mut input = open(path, 0)?;
    let mut buffer = Vec::new();
    let mut end = None;
    while let Some(line) = read_line(&mut input, &mut buffer)? {
        if let Some(row) = line.row
            && row["type"] == "session/end-seed"
            && row["data"]["inherited"] == true
        {
            end = row["seq"].as_u64();
        }
    }
    end.ok_or(io::ErrorKind::InvalidData.into())
}

pub(super) fn call_id(value: &Value) -> Option<String> {
    let id = value.as_str()?;
    if id.contains('|') {
        return Some(format!("dsh:{}", crate::sha256_hex(id.as_bytes())));
    }
    identifier(value).map(str::to_owned)
}

fn content(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(clean(text));
    }
    let text: String = value
        .as_array()?
        .iter()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect();
    (!text.is_empty()).then(|| clean(&text))
}

fn reported_usage(data: &Value) -> Option<&Value> {
    let usage = data.get("usage").or_else(|| {
        let record = data["stream"]
            .as_array()?
            .iter()
            .rev()
            .find(|row| row["type"] == "chunk" && row["chunk"]["type"] == "usage")?;
        record["chunk"].get("usage")
    })?;
    let optional = |field| {
        if usage.get(field).is_none() {
            Some(0)
        } else {
            tokens(usage, field)
        }
    };
    let output = tokens(usage, "outputTokens")?;
    let total = tokens(usage, "inputTokens")?
        + optional("cacheReadTokens")?
        + optional("cacheWriteTokens")?
        + output;
    if optional("reasoningTokens")? > output
        || (usage.get("totalTokens").is_some() && tokens(usage, "totalTokens")? != total)
    {
        return None;
    }
    Some(usage)
}

pub(super) fn instant(value: &Value) -> Option<Utc> {
    value
        .as_i64()
        .filter(|ms| (0..=253_402_300_799_999).contains(ms))
        .map(Utc::from_millis)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Transcript {
    #[default]
    Header,
    Waiting {
        created: Option<Utc>,
        folder: String,
        inherited: Option<u64>,
    },
    Started,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        session: &str,
        path: &str,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let row = row.unwrap_or(&Value::Null);
        if matches!(self, Self::Header) {
            if row["type"] != "session"
                || row["version"] != 4
                || session_key(&row["id"]).as_deref() != Some(session)
            {
                return Err(io::ErrorKind::InvalidData.into());
            }
            *self = Self::Waiting {
                created: instant(&row["createdAt"]),
                folder: clean(
                    row["cwd"]
                        .as_str()
                        .filter(|s| s.len() <= 4096)
                        .unwrap_or_default(),
                ),
                inherited: if row["isSeeded"] == true {
                    Some(seed_end(path)?)
                } else {
                    None
                },
            };
            return Ok(());
        }
        let event = row["type"].as_str();
        let data = &row["data"];
        let message = &data["message"];
        let at = instant(&row["time"]);
        let model = identifier(&message["source"]["model"]);
        let mut send = |mut item: Value| {
            if let Self::Waiting {
                created,
                folder,
                inherited,
            } = self
            {
                if matches!(item["kind"].as_str(), Some("context" | "gap"))
                    || inherited.is_some_and(|end| row["seq"].as_u64().is_none_or(|seq| seq <= end))
                {
                    return Ok(());
                }
                emit(
                    json!({"kind":"session","body":folder,"at":created,"model":null,"turn":null}),
                )?;
                *self = Self::Started;
            }
            item["at"] = json!(at);
            item["model"] = json!(model);
            item["turn"] = Value::Null;
            emit(item)
        };
        match event {
            Some("user/message") => {
                let role = if data["source"]["kind"] == "user" {
                    "user"
                } else {
                    "context"
                };
                send(content(&data["content"]).map_or_else(
                    || json!({"kind":"gap"}),
                    |body| json!({"kind":role,"body":body}),
                ))?;
            }
            Some("assistant/message" | "assistant/attempt") => {
                if let Some(body) = content(&message["content"]) {
                    send(json!({"kind":"assistant","body":body}))?;
                }
                let usage = reported_usage(data).unwrap_or(&Value::Null);
                let id = identifier(&message["id"]).map(String::from).or_else(|| {
                    row["seq"]
                        .as_u64()
                        .map(|seq| format!("dsh:{session}:{seq}"))
                });
                send(json!({
                    "kind":"usage","request":null,"last":null,"total":null,
                    "response":{
                        "message":id,
                        "uncached":tokens(usage,"inputTokens"),
                        "cached":tokens(usage,"cacheReadTokens"),
                        "cacheWrite":tokens(usage,"cacheWriteTokens"),
                        "output":tokens(usage,"outputTokens"),
                        "reasoning":tokens(usage,"reasoningTokens")
                    }
                }))?;
            }
            Some("tool/call") => {
                if let (Some(call), Some(name), Some(args)) = (
                    call_id(&data["callId"]),
                    identifier(&data["name"]),
                    data["arguments"].as_str(),
                ) {
                    send(json!({"kind":"call","call":call,"name":name,"body":clean(args)}))?;
                } else {
                    send(json!({"kind":"gap"}))?;
                }
            }
            Some("tool/result") if row["surfaceOp"]["op"] != "replace" => {
                if let Some(call) = call_id(&message["toolCallId"]) {
                    send(
                        json!({"kind":"result","call":call,"body":content(&message["content"]).unwrap_or_else(|| "[omitted]".into())}),
                    )?;
                } else {
                    send(json!({"kind":"gap"}))?;
                }
            }
            None => send(json!({"kind":"gap"}))?,
            _ => (),
        }
        Ok(())
    }
}
