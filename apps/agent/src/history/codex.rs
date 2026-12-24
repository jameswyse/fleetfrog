use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::content::{clean, content, identifier, tokens};
use crate::time::Utc;

fn counts(row: &Value) -> Option<Value> {
    let number = |key: &str| tokens(row, key);
    let mut counts = json!({
        "input": number("input_tokens")?,
        "output": number("output_tokens")?,
        "cached": number("cached_input_tokens"),
        "reasoning": number("reasoning_output_tokens"),
    });
    if row.get("cache_write_input_tokens").is_some() {
        counts["cacheWrite"] = json!(number("cache_write_input_tokens"));
    }
    Some(counts)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Speed {
    Standard,
    Fast,
    Ultrafast,
    Unknown,
}

impl Speed {
    fn from_service_tier(tier: &Value) -> Self {
        match tier.as_str() {
            Some("default") => Self::Standard,
            Some("priority" | "fast") => Self::Fast,
            Some("ultrafast") => Self::Ultrafast,
            None if tier.is_null() => Self::Standard,
            _ => Self::Unknown,
        }
    }

    fn name(self) -> Option<&'static str> {
        match self {
            Self::Standard => Some("standard"),
            Self::Fast => Some("fast"),
            Self::Ultrafast => Some("ultrafast"),
            Self::Unknown => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Transcript {
    started: bool,
    model: Option<String>,
    turn: Option<String>,
    speed: Option<Speed>,
    #[serde(default)]
    response: Option<Response>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Response {
    id: String,
    counts: Value,
}

fn own_turn(row: &Value) -> Option<&str> {
    let payload = &row["payload"];

    payload["turn_id"]
        .as_str()
        .or(payload["internal_chat_message_metadata_passthrough"]["turn_id"].as_str())
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<&Value>,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut event = self.event(row.unwrap_or(&Value::Null));
        let opening = event["kind"] == "session";

        if self.started && opening {
            event = json!({"kind":"notice","at":event["at"],"model":event["model"],"turn":event["turn"]});
        } else if !self.started && !opening {
            emit(json!({
                "kind":"session","body":"","at":event["at"],"model":null,"turn":null
            }))?;
        }

        self.started = true;
        emit(event)
    }

    fn event(&mut self, row: &Value) -> Value {
        let payload = &row["payload"];
        let mut event = match row["type"].as_str() {
            Some("session_meta") => payload["cwd"]
                .as_str()
                .map(|cwd| json!({"kind": "session", "body": clean(cwd)})),
            Some("turn_context") => {
                self.model = identifier(&payload["model"]).map(String::from);
                self.turn = identifier(&payload["turn_id"]).map(String::from);
                payload["cwd"]
                    .as_str()
                    .map(|cwd| json!({"kind": "context", "body": clean(cwd)}))
            }
            Some("response_item") => response(payload),
            Some("event_msg") if payload["type"] == "token_count" => {
                let info = &payload["info"];
                let total = counts(&info["total_token_usage"]);
                let last = counts(&info["last_token_usage"]);
                let response = self
                    .response
                    .take_if(|_| last.is_some())
                    .filter(|response| Some(&response.counts) == last.as_ref());

                (total.is_some() || last.is_some()).then(|| {
                    let mut usage = json!({
                        "kind": "usage",
                        "request": identifier(&payload["request_id"]),
                        "total": total,
                        "last": last,
                    });
                    if let Some(speed) = self.speed {
                        usage["speed"] = json!(speed.name());
                    }
                    if let Some(response) = response {
                        usage["responseId"] = json!(response.id);
                    }
                    usage
                })
            }
            Some("event_msg") => {
                if payload["type"] == "thread_settings_applied"
                    && let Some(tier) = payload["thread_settings"].get("service_tier")
                {
                    self.speed = Some(Speed::from_service_tier(tier));
                }
                Some(json!({"kind": "notice"}))
            }
            Some("token_usage_record") => {
                self.response = identifier(&payload["response_id"])
                    .zip(counts(&payload["usage"]))
                    .map(|(id, counts)| Response {
                        id: id.to_owned(),
                        counts,
                    });
                None
            }
            _ => None,
        }
        .unwrap_or_else(|| json!({"kind": "gap"}));
        event["at"] = json!(row["timestamp"].as_str().and_then(Utc::parse));
        event["model"] = json!(self.model);
        event["turn"] = match own_turn(row) {
            Some(turn) if self.turn.as_deref() != Some(turn) => {
                json!(identifier(&json!(turn)).or(self.turn.as_deref()))
            }
            _ => json!(self.turn),
        };
        event
    }
}

fn response(p: &Value) -> Option<Value> {
    match p["type"].as_str()? {
        "message" => {
            let kind = p["role"].as_str()?;
            if !matches!(kind, "user" | "assistant" | "developer" | "system") {
                return None;
            }
            Some(json!({"kind":kind,"body":content(&p["content"])?}))
        }
        "function_call" | "custom_tool_call" => {
            let arguments = if p["type"] == "function_call" {
                &p["arguments"]
            } else {
                &p["input"]
            };
            Some(json!({
                "kind": "call",
                "name": identifier(&p["name"])?,
                "call": identifier(&p["call_id"])?,
                "body": clean(arguments.as_str()?),
            }))
        }
        "function_call_output" | "custom_tool_call_output" => Some(json!({
            "kind": "result",
            "call": identifier(&p["call_id"])?,
            "body": content(&p["output"])?,
        })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::Transcript;
    use serde_json::{Value, json};

    #[test]
    fn reports_the_speed_each_response_ran_at() {
        let mut transcript = Transcript::default();
        let mut speed_after = |tier: Option<Value>| {
            if let Some(tier) = tier {
                let settings = json!({"service_tier":tier});
                transcript.event(&json!({"type":"event_msg","payload":{
                    "type":"thread_settings_applied","thread_settings":settings
                }}));
            }
            let tokens = json!({"input_tokens":4,"output_tokens":2});
            let usage = transcript.event(&json!({"type":"event_msg","payload":{
                "type":"token_count","info":{"last_token_usage":tokens}
            }}));
            usage.get("speed").cloned()
        };

        assert_eq!(speed_after(None), None);
        for (tier, speed) in [
            (json!("default"), json!("standard")),
            (json!("priority"), json!("fast")),
            (json!("ultrafast"), json!("ultrafast")),
            (json!("undocumented"), Value::Null),
            (json!(7), Value::Null),
            (Value::Null, json!("standard")),
        ] {
            assert_eq!(speed_after(Some(tier)), Some(speed.clone()));
            assert_eq!(speed_after(None), Some(speed));
        }
    }

    #[test]
    fn an_event_belongs_to_the_turn_its_own_row_names() {
        let mut transcript = Transcript::default();
        let mut turn = |row: Value| transcript.event(&row)["turn"].clone();
        let message = |passthrough: Value| {
            json!({"type":"response_item","payload":{
                "type":"message","role":"assistant","content":"Pears",
                "internal_chat_message_metadata_passthrough":passthrough
            }})
        };
        let usage = json!({"type":"event_msg","payload":{
            "type":"token_count","info":{"last_token_usage":{"input_tokens":4,"output_tokens":2}}
        }});

        assert_eq!(
            turn(json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"one"}})),
            "one"
        );
        assert_eq!(turn(usage.clone()), Value::Null);
        assert_eq!(
            turn(json!({"type":"turn_context","payload":{"turn_id":"one","cwd":"/orchard"}})),
            "one"
        );
        assert_eq!(turn(message(json!({"turn_id":"two"}))), "two");
        assert_eq!(turn(message(Value::Null)), "one");
        assert_eq!(turn(message(json!({"turn_id":"not an identifier"}))), "one");
        assert_eq!(turn(usage), "one");
    }

    #[test]
    fn names_the_response_only_on_the_usage_it_reported() {
        let mut transcript = Transcript::default();
        let counts = |output: u64| json!({"input_tokens":4,"output_tokens":output});
        let record = |id: &str, output: u64| json!({"type":"token_usage_record","payload":{"response_id":id,"usage":counts(output)}});
        let count = |output: u64| {
            json!({"type":"event_msg","payload":{
                "type":"token_count","info":{"last_token_usage":counts(output)}
            }})
        };
        let limits = json!({"type":"event_msg","payload":{"type":"token_count","info":null}});
        let mut response = |row: Value| transcript.event(&row).get("responseId").cloned();

        assert_eq!(response(record("resp_1", 2)), None);
        assert_eq!(response(limits), None);
        assert_eq!(response(count(2)), Some(json!("resp_1")));
        assert_eq!(response(count(2)), None);
        response(record("resp_2", 7));
        assert_eq!(response(count(8)), None);
        assert_eq!(response(count(7)), None);
    }

    #[test]
    fn keeps_text_and_call_ids_around_withheld_images() {
        let blocks = json!([
            {"type":"input_text","text":"before"},
            {"type":"input_image","image_url":"omit"},
            {"type":"output_text","text":"after"}
        ]);
        for payload in [
            json!({"type":"message","role":"user","content":blocks}),
            json!({"type":"function_call_output","call_id":"one","output":blocks}),
        ] {
            let event =
                Transcript::default().event(&json!({"type":"response_item","payload":payload}));
            assert_eq!(event["body"], "before\n[omitted]\nafter");
            assert_eq!(event["call"], payload["call_id"]);
        }
    }

    #[test]
    fn removes_credentials_from_commands_and_their_output() {
        let event = |payload: Value| {
            Transcript::default().event(&json!({"type":"response_item","payload":payload}))
        };
        let command = json!({"cmd":"db --password hunter2 --verbose"}).to_string();
        let output = "cache_key=sample\nTOKEN=hunter2\ntotal_tokens: 12";

        assert_eq!(
            event(
                json!({"type":"function_call","call_id":"one","name":"exec_command","arguments":command})
            )["body"],
            r#"{"cmd":"db --password [redacted] --verbose"}"#
        );
        assert_eq!(
            event(json!({"type":"function_call_output","call_id":"one","output":output}))["body"],
            "cache_key=sample\nTOKEN=[redacted]\ntotal_tokens: 12"
        );
    }
}
