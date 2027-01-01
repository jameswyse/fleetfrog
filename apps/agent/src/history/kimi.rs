use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{call_id, clean, content, identifier, instant, tokens};
use super::origin;
use super::sources::{SessionFile, Source, hashed_key, session_file};
use super::transcript::open;
use crate::config::is_uuid;
use crate::protocol::{HistoryOrigin, HistoryTool, Recording};
use crate::time::Utc;

const NEWEST_FORMAT: (u32, u32) = (1, 5);
const DIRECT_PROVIDERS: [&str; 4] = ["anthropic", "fireworks-ai", "openai", "xai"];
const MAIN_AGENT: &str = "main";

fn session_key(id: &str) -> String {
    ["session_", "ses_"]
        .iter()
        .find_map(|prefix| id.strip_prefix(prefix))
        .filter(|id| is_uuid(id))
        .map_or_else(
            || hashed_key(&format!("fleetfrog:kimi-code:{id}")),
            str::to_ascii_lowercase,
        )
}

fn folders(parent: &Path) -> impl Iterator<Item = String> {
    parent
        .read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| entry.file_name().into_string().ok())
}

pub(super) fn list(root: &Path) -> Vec<SessionFile> {
    let mut files = Vec::new();

    for workspace in folders(root) {
        let workspace = root.join(workspace);

        for id in folders(&workspace) {
            let session = workspace.join(&id);

            if !session.join("state.json").is_file() {
                continue;
            }

            for agent in folders(&session.join("agents")) {
                let log = session.join("agents").join(&agent).join("wire.jsonl");
                let subagent = match agent.as_str() {
                    MAIN_AGENT => None,
                    _ if identifier(&json!(agent)).is_some() => Some(agent),
                    _ => continue,
                };
                let recording = Recording {
                    session: session_key(&id),
                    subagent,
                };

                files.extend(session_file(
                    log,
                    HistoryTool::KimiCode,
                    recording,
                    Source::Log,
                ));
            }
        }
    }

    files
}

fn state(log: &str) -> io::Result<Value> {
    let path = Path::new(log)
        .ancestors()
        .nth(3)
        .map(|session| session.join("state.json"));
    let path = path.as_deref().and_then(Path::to_str);

    Ok(serde_json::from_reader(open(
        path.ok_or(io::ErrorKind::InvalidInput)?,
        0,
    )?)?)
}

pub(super) fn origin(file: &SessionFile) -> HistoryOrigin {
    origin_in(&state(&file.path).unwrap_or_default(), file)
}

pub(super) fn readable_origin(file: &SessionFile) -> io::Result<HistoryOrigin> {
    let state = state(&file.path)?;
    let origin = origin_in(&state, file);

    if origin.folder.is_none() && !state["cwd"].is_null() {
        return Err(io::ErrorKind::InvalidData.into());
    }

    Ok(origin)
}

fn origin_in(state: &Value, file: &SessionFile) -> HistoryOrigin {
    let Recording { session, subagent } = &file.key.recording;
    let forked_from = state["forkedFrom"].as_str().map(session_key);

    HistoryOrigin {
        folder: origin::folder(&state["cwd"]),
        repository: None,
        parent: subagent.as_ref().map(|_| session.clone()),
        forked_from: forked_from.filter(|_| subagent.is_none()),
    }
}

fn is_readable(header: &Value) -> bool {
    let version = header["min_protocol_version"]
        .as_str()
        .or_else(|| header["protocol_version"].as_str())
        .and_then(|version| version.split_once('.'))
        .and_then(|(major, minor)| Some((major.parse().ok()?, minor.parse().ok()?)));

    header["type"] == "metadata" && version.is_some_and(|version| version <= NEWEST_FORMAT)
}

pub(super) fn model(alias: &Value) -> Option<String> {
    let alias = identifier(alias)?;

    Some(match alias.split_once('/') {
        Some((provider, model)) if DIRECT_PROVIDERS.contains(&provider) => model.to_owned(),
        _ => alias.to_owned(),
    })
}

fn text(value: &Value) -> Option<String> {
    let has_parts = value.as_array().is_some_and(|parts| !parts.is_empty());

    content(value)
        .or_else(|| has_parts.then(|| "[omitted]".to_owned()))
        .filter(|text| !text.is_empty())
}

fn typed_command(origin: &Value) -> Option<String> {
    let field = |name: &str| origin[name].as_str();
    let (name, arguments) = match field("kind")? {
        "skill_activation" if origin["trigger"] == "user-slash" => {
            (field("skillName")?.to_owned(), field("skillArgs"))
        }
        "plugin_command" => (
            format!("{}:{}", field("pluginId")?, field("commandName")?),
            field("commandArgs"),
        ),
        _ => return None,
    };
    let command = format!("/{name} {}", arguments.unwrap_or_default());

    Some(clean(command.trim_end()))
}

fn is_prompt(origin: &Value) -> bool {
    match origin["kind"].as_str() {
        None | Some("user") => true,
        Some("system_trigger") => origin["name"] == "subagent",
        _ => false,
    }
}

fn prompt(message: &Value) -> Vec<Value> {
    let sent = &message["content"];
    let parts = sent.as_array().map_or(&[][..], Vec::as_slice);
    let marked = |part: &Value| part["meta"]["source"].is_string();
    let skills = message["origin"]["skillActivations"]
        .as_array()
        .map_or(0, Vec::len);
    let marks_skills = parts
        .iter()
        .any(|part| part["meta"]["source"] == "skill activation");
    let mut unmarked_skills = if marks_skills { 0 } else { skills };
    let (added, typed): (Vec<&Value>, Vec<&Value>) = parts.iter().partition(|part| {
        if marked(part) {
            return true;
        }

        let skill = part["type"] == "text" && unmarked_skills > 0;

        unmarked_skills -= usize::from(skill);
        skill
    });
    let typed = if added.is_empty() {
        text(sent)
    } else {
        text(&json!(typed))
    };
    let setup = text(&json!(added)).map(|body| json!({"kind":"developer","body":body}));

    if typed.is_none() && setup.is_none() {
        return vec![json!({"kind":"gap"})];
    }
    typed
        .map(|body| json!({"kind":"user","body":body}))
        .into_iter()
        .chain(setup)
        .collect()
}

fn incoming(message: &Value) -> Vec<Value> {
    let origin = &message["origin"];

    if origin["kind"] == "compaction_summary" {
        return Vec::new();
    }
    if is_prompt(origin) {
        return prompt(message);
    }

    let command = typed_command(origin).map(|body| json!({"kind":"user","body":body}));
    let setup = text(&message["content"]).map(|body| json!({"kind":"developer","body":body}));

    command.into_iter().chain(setup).collect()
}

fn reply(part: &Value) -> Option<Value> {
    let body = match part["type"].as_str() {
        Some("think") => return None,
        Some("text") => clean(part["text"].as_str().unwrap_or_default()),
        _ => "[omitted]".to_owned(),
    };

    (!body.is_empty()).then(|| json!({"kind":"assistant","body":body}))
}

fn call(id: Option<&str>, name: &Value, arguments: &Value) -> Value {
    let body = arguments
        .as_str()
        .map_or_else(|| arguments.to_string(), str::to_owned);

    match (id, identifier(name)) {
        (Some(call), Some(name)) => {
            json!({"kind":"call","call":call,"name":name,"body":clean(&body)})
        }
        _ => json!({"kind":"gap"}),
    }
}

fn summary(row: &Value) -> String {
    let summary = &row["summary"];

    text(summary)
        .or_else(|| text(&summary["content"]))
        .or_else(|| text(&row["contextSummary"]))
        .unwrap_or_else(|| "[omitted]".to_owned())
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    opened: bool,
    started: bool,
    folder: String,
    at: Option<Utc>,
    model: Option<String>,
    step: String,
    replying: bool,
    open_calls: BTreeMap<String, String>,
    usage: Option<Value>,
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let row = row.unwrap_or(&Value::Null);

        if !self.opened {
            if !is_readable(row) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            self.opened = true;
            self.at = instant(&row["created_at"]);
            return Ok(());
        }

        self.at = instant(&row["time"]).or(self.at);

        let event = &row["event"];
        let continues_reply = event["type"] == "content.part";
        let events = self.read(row);
        let ends_reply =
            !events.is_empty() || event["type"] == "step.end" || row["type"] == "turn.ended";
        let usage = if ends_reply && !continues_reply {
            self.usage.take()
        } else {
            None
        };

        if row["type"] == "usage.record" {
            let usage_of_reply = row["usageScope"] == "turn";
            let usage = self.usage(row, usage_of_reply);

            if usage_of_reply && self.replying {
                let earlier = self.usage.replace(usage);

                return earlier.map_or(Ok(()), |usage| self.send(usage, &mut emit));
            }
            return self.send(usage, &mut emit);
        }

        usage
            .into_iter()
            .chain(events)
            .try_for_each(|event| self.send(event, &mut emit))
    }

    fn send(
        &mut self,
        mut event: Value,
        emit: &mut impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        if !self.started {
            emit(json!({
                "kind":"session","body":self.folder,"at":self.at,"model":null,"turn":null
            }))?;
            self.started = true;
        }
        if event["kind"] != "usage" {
            let is_reply = matches!(event["kind"].as_str(), Some("assistant" | "call"));

            event["at"] = json!(self.at);
            event["model"] = json!(self.model.as_deref().filter(|_| is_reply));
            event["turn"] = Value::Null;
        }
        emit(event)
    }

    fn usage(&mut self, row: &Value, usage_of_reply: bool) -> Value {
        let counts = &row["usage"];
        let model = model(&row["model"]);
        let mut usage = json!({
            "kind":"usage","at":self.at,"model":model,"turn":null,
            "request":null,"last":null,"total":null,
            "response":{
                "message":instant(&row["time"])
                    .map(|at| format!("kimi:{}:{}", self.step, at.millis())),
                "uncached":tokens(counts,"inputOther"),
                "cached":tokens(counts,"inputCacheRead"),
                "cacheWrite":tokens(counts,"inputCacheCreation"),
                "output":tokens(counts,"output"),
                "reasoning":null
            }
        });

        if usage_of_reply {
            self.model = model;
        } else {
            usage["background"] = json!(true);
        }
        usage
    }

    fn read(&mut self, row: &Value) -> Vec<Value> {
        match row["type"].as_str() {
            Some("profile.bind" | "config.update") => {
                if let Some(folder) = row["environmentDisclosure"]["cwd"].as_str() {
                    self.folder = clean(folder);
                }
                self.model = model(&row["modelAlias"]).or(self.model.take());
                Vec::new()
            }
            Some("context.append_message") => self.message(&row["message"]),
            Some("context.append_loop_event") => {
                self.loop_event(&row["event"]).into_iter().collect()
            }
            Some("context.apply_compaction") => {
                vec![json!({"kind":"compaction","body":summary(row)})]
            }
            None => vec![json!({"kind":"gap"})],
            _ => Vec::new(),
        }
    }

    fn message(&mut self, message: &Value) -> Vec<Value> {
        match message["role"].as_str() {
            Some("assistant") => {
                let list = |name: &str| message[name].as_array().map_or(&[][..], Vec::as_slice);
                let replies = list("content").iter().filter_map(reply);
                let calls = list("toolCalls").iter().map(|made| {
                    let function = made.get("function").unwrap_or(made);
                    let id = self.open_call(&made["id"], &Value::Null);

                    call(id.as_deref(), &function["name"], &function["arguments"])
                });

                replies.chain(calls).collect()
            }
            Some("tool") => vec![self.result(&message["toolCallId"], &message["content"])],
            Some("system") => Vec::new(),
            _ => incoming(message),
        }
    }

    fn loop_event(&mut self, event: &Value) -> Option<Value> {
        match event["type"].as_str()? {
            "step.begin" => {
                self.step = identifier(&event["uuid"]).unwrap_or_default().to_owned();
                self.replying = true;
                None
            }
            "step.end" => {
                self.replying = false;
                None
            }
            "content.part" => reply(&event["part"]),
            "tool.call" => {
                let id = self.open_call(&event["toolCallId"], &event["uuid"]);
                let arguments = event.get("args").unwrap_or(&event["argsRaw"]);

                Some(call(id.as_deref(), &event["name"], arguments))
            }
            "tool.result" => Some(self.result(&event["toolCallId"], &event["result"]["output"])),
            _ => None,
        }
    }

    fn open_call(&mut self, id: &Value, unique: &Value) -> Option<String> {
        let call = identifier(unique)
            .map(str::to_owned)
            .or_else(|| call_id(id, "kimi"))?;

        self.open_calls
            .insert(id.as_str().unwrap_or_default().to_owned(), call.clone());
        Some(call)
    }

    fn result(&mut self, id: &Value, output: &Value) -> Value {
        let call = id
            .as_str()
            .and_then(|id| self.open_calls.remove(id))
            .or_else(|| call_id(id, "kimi"));

        call.map_or_else(
            || json!({"kind":"gap"}),
            |call| {
                let body = content(output).unwrap_or_else(|| "[omitted]".to_owned());

                json!({"kind":"result","call":call,"body":body})
            },
        )
    }
}
