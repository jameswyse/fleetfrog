use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, content, identifier, is_token_count, tokens};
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

fn block_event(role: &str, speaker: &str, block: &Value) -> Option<Value> {
    match block["type"].as_str()? {
        "text" => Some(json!({"kind":speaker, "body":clean(block["text"].as_str()?)})),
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

fn cache_split(usage: &Value) -> Option<(u64, u64)> {
    let split = &usage["cache_creation"];
    let count = |key: &str| {
        if split.get(key).is_some() {
            tokens(split, key)
        } else {
            Some(0)
        }
    };
    if !split.is_object() {
        return None;
    }
    Some((
        count("ephemeral_5m_input_tokens")?,
        count("ephemeral_1h_input_tokens")?,
    ))
}

fn writes_by_duration(usage: &Value) -> Option<(u64, u64)> {
    let mut messages = usage["iterations"]
        .as_array()?
        .iter()
        .filter(|row| row["type"] == "message");
    let first = cache_split(messages.next()?)?;
    messages.try_fold(first, |(short, long), message| {
        let (five, hour) = cache_split(message)?;
        Some((short.checked_add(five)?, long.checked_add(hour)?))
    })
}

fn compacted(usage: &Value, iterations: &[Value]) -> bool {
    let counts = [
        "input_tokens",
        "output_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
    ];
    usage["input_tokens"] == 0
        && usage["output_tokens"] == 0
        && counts[2..]
            .iter()
            .all(|key| usage.get(key).is_none() || usage[key] == 0)
        && iterations.iter().any(|row| {
            row["type"] == "message"
                && (counts
                    .iter()
                    .any(|key| row[key].as_u64().is_some_and(|n| n > 0))
                    || cache_split(row).is_some_and(|(five, hour)| five > 0 || hour > 0))
        })
}

pub(super) fn progress(row: &Value) -> Option<&Value> {
    let data = &row["data"];
    (row["type"] == "progress" && data["type"] == "agent_progress").then_some(&data["message"])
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
        mut cache_write,
        output,
        reasoning,
        mut cache_write_hour,
    ] = if invalid { [None; 6] } else { counts };
    if !invalid && let Some((five, hour)) = writes_by_duration(usage).or_else(|| cache_split(usage))
    {
        cache_write = cache_write.or_else(|| five.checked_add(hour).filter(|n| is_token_count(*n)));
        cache_write_hour = cache_write.map(|total| hour.min(total));
    }
    let mut claude = json!({
        "message":identifier(&row["message"]["id"]),
        "uncached":uncached,
        "cached":cached,
        "cacheWrite":cache_write,
        "output":output,
        "reasoning":reasoning
    });
    if cache_write_hour.is_some() || creation.get("ephemeral_1h_input_tokens").is_some() {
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Requestless {
    message: String,
    uuid: Option<String>,
    started_at: Utc,
    input: [Option<u64>; 3],
    output: Option<u64>,
}

impl Requestless {
    fn next(previous: Option<Self>, row: &Value, at: Option<Utc>) -> Option<Self> {
        let message = &row["message"];
        let parent = identifier(&row["parentUuid"]);
        let uuid = identifier(&row["uuid"]).map(str::to_owned);
        if row["type"] == "user" {
            let mut prior = previous?;
            let results = message["content"].as_array()?;
            if parent.is_some()
                && parent == prior.uuid.as_deref()
                && !results.is_empty()
                && results.iter().all(|block| block["type"] == "tool_result")
            {
                prior.uuid = uuid;
                return Some(prior);
            }
            return None;
        }
        if row["type"] != "assistant" || identifier(&row["requestId"]).is_some() {
            return None;
        }
        let id = identifier(&message["id"])?;
        let usage = &message["usage"];
        let input = [
            "input_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
        ]
        .map(|key| tokens(usage, key));
        let output = tokens(usage, "output_tokens");
        let mut started_at = at?;
        if let Some(prior) = previous
            && prior.message == id
            && prior.input == input
            && (parent.is_some() && parent == prior.uuid.as_deref()
                || uuid.is_none() && prior.uuid.is_none() && output > prior.output)
        {
            started_at = prior.started_at;
        }
        Some(Self {
            message: id.to_owned(),
            uuid,
            started_at,
            input,
            output,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) ends_with_command: bool,
    #[serde(default)]
    latest: Option<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requestless: Option<Requestless>,
}

fn message_sent_while_working(row: &Value) -> Option<&Value> {
    let attachment = &row["attachment"];
    let is_from_a_person = row["type"] == "attachment"
        && attachment["type"] == "queued_command"
        && attachment["commandMode"] == "prompt"
        && attachment["isMeta"] != true;

    is_from_a_person.then_some(&attachment["prompt"])
}

pub(super) const SKILL_DIRECTORY: &str = "Base directory for this skill: ";

pub(super) fn command(row: &Value) -> Option<&str> {
    if row["type"] != "user" || row["isMeta"] == true || row["message"]["role"] != "user" {
        return None;
    }
    let text = row["message"]["content"].as_str()?;
    text.starts_with("<command-message>").then_some(())?;
    identifier(&row["uuid"])?;
    let (_, rest) = text.split_once("<command-name>")?;
    let (name, _) = rest.split_once("</command-name>")?;
    name.starts_with('/').then_some(name)
}

pub(super) fn inline_skill(meta: &Value) -> Option<(&str, &str)> {
    if meta["type"] != "user"
        || meta["isMeta"] != true
        || meta["parentUuid"].is_null()
        || !meta["sourceToolUseID"].is_null()
        || meta["message"]["role"] != "user"
    {
        return None;
    }
    let [first, second] = meta["message"]["content"].as_array()?.as_slice() else {
        return None;
    };
    if first["type"] != "text" || second["type"] != "text" {
        return None;
    }
    let request = first["text"].as_str()?;
    let skill = second["text"].as_str()?;
    (!request.starts_with(SKILL_DIRECTORY) && skill.starts_with(SKILL_DIRECTORY))
        .then_some((request, skill))
}

pub(super) fn inline_request<'a>(row: &Value, name: &str, meta: &'a Value) -> Option<&'a str> {
    if meta["parentUuid"] != row["uuid"] {
        return None;
    }
    let (request, _) = inline_skill(meta)?;
    let text = row["message"]["content"].as_str()?;
    let args = match text.split_once("<command-args>") {
        Some((_, args)) => args.strip_suffix("</command-args>")?,
        None => "",
    };
    let before = request.strip_suffix(args)?.trim_end();
    let prefix = before.strip_suffix(name)?;
    (!prefix.trim().is_empty()).then_some(request)
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        main: bool,
        request: Option<&str>,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let Some(row) = row else {
            return if self.started {
                emit(json!({"kind":"gap","at":null,"model":null,"turn":null}))
            } else {
                Ok(())
            };
        };
        let outer = row;
        let nested = progress(outer);
        let row = nested.unwrap_or(outer);
        let sidechain = main && row["isSidechain"] == true;
        let usage_only = nested.is_some() || sidechain && row["agentId"].is_string();
        if usage_only
            && (row["type"] != "assistant"
                || row["message"]["role"] != "assistant"
                || row["message"]["model"] == "<synthetic>"
                || row["isMeta"] == true
                || outer["isMeta"] == true
                || !outer["forkedFrom"].is_null()
                || !row["forkedFrom"].is_null()
                || !row["message"]["usage"].is_object()
                || (identifier(&row["requestId"]).is_none()
                    && identifier(&row["message"]["id"]).is_none()))
        {
            return Ok(());
        }
        let recorded = row["timestamp"].as_str().and_then(Utc::parse);
        self.latest = self.latest.max(recorded);

        let queued = message_sent_while_working(row);
        let (role, at) = match row["type"].as_str() {
            Some(role @ ("user" | "assistant")) => (role, recorded),
            _ if queued.is_some() => ("user", self.latest),
            _ => return Ok(()),
        };
        self.requestless = Requestless::next(self.requestless.take(), row, at);
        let mut send = |mut event: Value, model: Option<&str>| {
            if event["kind"] == "usage" {
                if let Some(reply) = &self.requestless {
                    event["claude"]["startedAt"] = json!(reply.started_at);
                }
                if usage_only {
                    event["background"] = json!(true);
                } else if sidechain {
                    event["claude"]["sidechain"] = json!(true);
                }
            }
            event["at"] = json!(at);
            event["model"] = json!(model);
            event["turn"] = Value::Null;
            emit(event)
        };

        if !self.started {
            let cwd = outer["cwd"].as_str().unwrap_or_default();
            send(json!({"kind":"session", "body":clean(cwd)}), None)?;
            self.started = true;
        }
        if let Some(prompt) = queued {
            let event = content(prompt)
                .or_else(|| {
                    prompt
                        .as_array()?
                        .iter()
                        .any(attachment)
                        .then(|| "[omitted]".to_owned())
                })
                .map_or_else(
                    || json!({"kind":"gap"}),
                    |body| json!({"kind":"user","body":body}),
                );

            return send(event, None);
        }

        let message = &row["message"];
        if row["isMeta"] == true || message["role"] != role || message["model"] == "<synthetic>" {
            return send(json!({"kind":"gap"}), None);
        }
        let model = identifier(&message["model"]);
        let speaker = if row["isCompactSummary"] == true {
            "compaction"
        } else {
            role
        };
        if !usage_only {
            match &message["content"] {
                Value::String(text) => send(
                    json!({"kind":speaker,"body":clean(request.unwrap_or(text))}),
                    model,
                )?,
                Value::Array(blocks) if !blocks.is_empty() => {
                    for block in blocks {
                        send(
                            block_event(role, speaker, block)
                                .unwrap_or_else(|| json!({"kind":"gap"})),
                            model,
                        )?;
                    }
                }
                _ => send(json!({"kind":"gap"}), model)?,
            }
        }
        let usage = &message["usage"];
        let copied_from_fork = !row["forkedFrom"].is_null();
        if role == "assistant" && usage.is_object() && !copied_from_fork {
            let iterations = usage["iterations"].as_array();
            let copy = iterations.is_some_and(|rows| compacted(usage, rows));
            if copy {
                send(json!({"kind":"gap"}), None)?;
            } else {
                send(observation(row, usage, None), model)?;
            }
            if let Some(iterations) = iterations {
                for (index, iteration) in iterations.iter().enumerate() {
                    if iteration["type"] == "advisor_message" && iteration["model"] != "<synthetic>"
                    {
                        if copy {
                            send(json!({"kind":"gap"}), None)?;
                            continue;
                        }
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

#[cfg(test)]
mod tests {
    use super::Transcript;
    use serde_json::{Value, json};

    fn events(rows: impl IntoIterator<Item = Value>) -> Vec<Value> {
        let mut transcript = Transcript::default();
        let mut events = Vec::new();

        for row in rows {
            transcript
                .visit(Some(&row), true, None, |event| {
                    events.push(event);
                    Ok(())
                })
                .unwrap();
        }
        events.split_off(1)
    }

    fn at(second: u32) -> String {
        format!("2026-09-01T10:00:{second:02}.000Z")
    }

    fn reply(usage: Value) -> Value {
        json!({"type":"assistant","requestId":"request","timestamp":at(1),
            "message":{"id":"message","role":"assistant","model":"sonnet","content":"answer","usage":usage}})
    }

    #[test]
    fn cache_writes_use_the_reported_total_and_the_complete_message_breakdown() {
        let split =
            |five, hour| json!({"ephemeral_5m_input_tokens":five,"ephemeral_1h_input_tokens":hour});
        let part = |five, hour| json!({"type":"message","cache_creation":split(five, hour)});
        let usage = |row| events([reply(row)]).pop().unwrap()["claude"].clone();
        let split_only =
            usage(json!({"input_tokens":1,"output_tokens":2,"cache_creation":split(40,60)}));
        assert_eq!(split_only["cacheWrite"], 100);
        assert_eq!(split_only["cacheWriteHour"], 60);
        let complete = usage(
            json!({"input_tokens":1,"output_tokens":2,"cache_creation_input_tokens":100,
            "cache_creation":split(0,60),"iterations":[part(0,60),part(0,40)]}),
        );
        assert_eq!(complete["cacheWrite"], 100);
        assert_eq!(complete["cacheWriteHour"], 100);
        let incomplete = usage(
            json!({"input_tokens":1,"output_tokens":2,"cache_creation_input_tokens":100,
            "cache_creation":split(40,60),"iterations":[part(0,20),{"type":"message"}]}),
        );
        assert_eq!(incomplete["cacheWriteHour"], 60);
    }

    #[test]
    fn a_compaction_copy_keeps_its_event_count_without_an_advisor_charge() {
        let mut row = reply(
            json!({"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,
            "cache_creation_input_tokens":0,"cache_creation":{"ephemeral_1h_input_tokens":100},
            "iterations":[{"type":"message","input_tokens":2},{"type":"advisor_message","model":"opus","input_tokens":7,"output_tokens":2}]}),
        );
        let copy = events([row.clone()]);
        assert_eq!(copy.len(), 3);
        assert_eq!(copy[1]["kind"], "gap");
        let usage = row["message"]["usage"].as_object_mut().unwrap();
        usage.remove("cache_creation_input_tokens");
        usage.remove("cache_read_input_tokens");
        assert_eq!(events([row.clone()]), copy);
        assert_eq!(copy[2]["kind"], "gap");
        row["message"]["usage"]["input_tokens"] = json!(2);
        assert_eq!(events([row])[2]["claude"]["advisor"], 1);
    }

    #[test]
    fn agent_progress_contributes_only_inner_usage_and_never_copied_fork_usage() {
        let message = reply(json!({"input_tokens":10,"output_tokens":2}));
        let mut inline = message.clone();
        inline["isSidechain"] = json!(true);
        let recorded = events([inline]);
        let report = recorded.last().unwrap();
        assert_eq!(report["claude"]["sidechain"], true);
        assert!(report.get("background").is_none());
        let mut progress = json!({"type":"progress","timestamp":at(2),"data":{"type":"agent_progress","message":message}});
        let sent = events([progress.clone()]);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["kind"], "usage");
        assert_eq!(sent[0]["at"], at(1));
        assert_eq!(sent[0]["background"], true);
        assert_eq!(sent[0]["claude"]["output"], 2);
        progress["data"]["message"]["forkedFrom"] = json!("elsewhere");
        assert!(
            events([message, progress])
                .iter()
                .all(|event| event.get("background").is_none())
        );
    }

    #[test]
    fn requestless_content_blocks_share_the_first_time_until_a_new_prompt() {
        let block = |second: u32, parent: &str, uuid: &str| {
            let mut row = reply(json!({"input_tokens":10,"output_tokens":5}));
            row["timestamp"] = json!(at(second));
            row["requestId"] = Value::Null;
            row["uuid"] = json!(uuid);
            row["parentUuid"] = json!(parent);
            row
        };
        let rows = events([
            block(1, "first", "one"),
            block(2, "one", "two"),
            json!({"type":"user","uuid":"three","parentUuid":"two","message":{"role":"user","content":"Next"}}),
            block(4, "three", "four"),
        ]);
        let starts: Vec<_> = rows
            .iter()
            .filter_map(|event| event["claude"]["startedAt"].as_str())
            .collect();
        assert_eq!(starts, [at(1), at(1), at(4)]);
    }

    #[test]
    fn a_message_sent_while_the_agent_works_appears_where_it_was_read() {
        let reply = |second, text: &str| {
            json!({"type":"assistant","timestamp":at(second),"message":{
                "role":"assistant","content":[{"type":"text","text":text}]
            }})
        };
        let queued = |mode: &str, prompt: Value| {
            json!({"type":"attachment","timestamp":at(1),"attachment":{
                "type":"queued_command","commandMode":mode,"prompt":prompt
            }})
        };
        let from_the_coordinator = json!({"type":"attachment","timestamp":at(1),"attachment":{
            "type":"queued_command","commandMode":"prompt","isMeta":true,"prompt":"Check in"
        }});
        let image = json!({"type":"image","source":{
            "type":"base64","media_type":"image/png","data":"AbCd"
        }});

        let read = events([
            reply(2, "Picking pears"),
            queued("prompt", json!("Pick plums too")),
            queued("task-notification", json!("Basket full")),
            from_the_coordinator,
            queued("prompt", json!([{"type":"text","text":"Like these"},image])),
            queued("prompt", json!([image])),
            reply(5, "Picking plums"),
        ]);
        let shown: Vec<_> = read
            .iter()
            .map(|event| (&event["kind"], &event["body"], event["at"].clone()))
            .collect();

        assert_eq!(
            shown,
            [
                (&json!("assistant"), &json!("Picking pears"), json!(at(2))),
                (&json!("user"), &json!("Pick plums too"), json!(at(2))),
                (
                    &json!("user"),
                    &json!("Like these\n[omitted]"),
                    json!(at(2))
                ),
                (&json!("user"), &json!("[omitted]"), json!(at(2))),
                (&json!("assistant"), &json!("Picking plums"), json!(at(5))),
            ]
        );
    }

    #[test]
    fn a_compaction_summary_is_not_something_the_person_said() {
        let summary = |content: Value| {
            json!({"type":"user","isCompactSummary":true,"timestamp":at(1),
                "message":{"role":"user","content":content}})
        };

        for event in events([
            summary(json!("Pears are picked")),
            summary(json!([{"type":"text","text":"Pears are picked"}])),
        ]) {
            assert_eq!(event["kind"], "compaction");
            assert_eq!(event["body"], "Pears are picked");
        }
    }
}
