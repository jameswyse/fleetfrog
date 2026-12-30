use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Emitted, Fact, Utc, identifier, sha256_hex, tagged, texts};

use crate::history::claude::{SKILL_DIRECTORY, inline_skill};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Command {
    id: Option<String>,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command: Option<String>,
}

fn hash(value: &str) -> String {
    sha256_hex(value.as_bytes())
}

pub(super) fn command(row: &Value) -> Option<Command> {
    let text = texts(&row["message"]["content"]).next()?;
    let name = tagged(text, "command-name")?.strip_prefix('/')?;
    Some(Command {
        id: identifier(&row["uuid"]).map(hash),
        name: hash(name.rsplit(':').next()?),
        command: identifier(&Value::from(name))
            .filter(|name| !name.contains('/') && name.len() <= 128)
            .map(str::to_owned),
    })
}

fn meta_text(row: &Value) -> Option<&str> {
    let message = &row["message"];
    if row["isMeta"] != true || message["role"] != "user" {
        return None;
    }

    let text = match &message["content"] {
        Value::String(text) => text.as_str(),
        Value::Array(parts) => match parts.as_slice() {
            [part] if part["type"] == "text" => part["text"].as_str()?,
            [_, _] => inline_skill(row)?.1,
            _ => return None,
        },
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

pub(super) fn record(
    row: &Value,
    at: Option<Utc>,
    emitted: &Emitted,
    slash: Option<&Command>,
    calls: &mut BTreeSet<String>,
    facts: &mut Vec<Value>,
) {
    let previous = emitted.first.checked_sub(1);
    if row["type"] == "user" {
        let Some(text) = meta_text(row) else {
            return;
        };
        let notice = !text.starts_with(SKILL_DIRECTORY);
        let source = &row["sourceToolUseID"];
        let (id, event) = if source.is_null() {
            let (Some(command), Some(body)) = (slash, text.strip_prefix(SKILL_DIRECTORY)) else {
                return;
            };
            let matches = if row["parentUuid"].is_null() {
                let directory = body
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .trim_end_matches(['/', '\\'])
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or_default();
                !directory.is_empty() && hash(directory) == command.name
            } else {
                command.id.is_some() && identifier(&row["parentUuid"]).map(hash) == command.id
            };
            if !matches {
                return;
            }
            (identifier(&row["uuid"]), previous)
        } else {
            (identifier(source), None)
        };
        if let Some(key) = id
            && !key.contains('/')
            && (event.is_some() || !source.is_null())
        {
            let key = hash(key);
            if !source.is_null() {
                let skill = calls.remove(&key);
                if notice && !skill {
                    return;
                }
            }
            let command = inline_skill(row)
                .and(slash)
                .and_then(|command| command.command.as_deref());
            facts.push(
                Fact::new("skill", &key, at)
                    .with("command", command)
                    .with("event", event)
                    .flag("notice", notice)
                    .with("characters", text.chars().count())
                    .into_value(),
            );
        }
        return;
    }

    let attachment = &row["attachment"];
    if row["type"] != "attachment" || attachment["type"] != "invoked_skills" {
        return;
    }
    let (Some(event), Some(id), Some(skills)) = (
        previous,
        identifier(&row["uuid"]),
        attachment["skills"].as_array(),
    ) else {
        return;
    };
    for (index, skill) in skills.iter().enumerate() {
        let Some(name) = identifier(&skill["name"]).filter(|s| !s.contains('/') && s.len() <= 128)
        else {
            continue;
        };
        let Some(text) = skill["content"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let key = sha256_hex(format!("{id}:{index}").as_bytes());
        facts.push(
            Fact::new("skill", &key, at)
                .with("event", event)
                .with("reattached", name)
                .with("characters", text.chars().count())
                .into_value(),
        );
    }
}
