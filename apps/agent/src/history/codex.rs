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
}

impl Transcript {
    pub(super) fn visit(
        &mut self,
        row: Option<Value>,
        mut emit: impl FnMut(Value) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut event = self.event(row.unwrap_or_default());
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

    fn event(&mut self, row: Value) -> Value {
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
            _ => None,
        }
        .unwrap_or_else(|| json!({"kind": "gap"}));
        event["at"] = json!(row["timestamp"].as_str().and_then(Utc::parse));
        event["model"] = json!(self.model);
        event["turn"] = json!(self.turn);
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
                transcript.event(json!({"type":"event_msg","payload":{
                    "type":"thread_settings_applied","thread_settings":settings
                }}));
            }
            let tokens = json!({"input_tokens":4,"output_tokens":2});
            let usage = transcript.event(json!({"type":"event_msg","payload":{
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
                Transcript::default().event(json!({"type":"response_item","payload":payload}));
            assert_eq!(event["body"], "before\n[omitted]\nafter");
            assert_eq!(event["call"], payload["call_id"]);
        }
    }

    #[test]
    fn withholds_multiline_credentials_in_tool_results() {
        for output in [
            "password: |\n  synthetic_marker\n  another_line",
            "password: &value |-\n  synthetic_marker",
            "password: !vault &value > # folded\n  synthetic_marker",
            "password: # configured separately\n  |-\n  synthetic_marker",
            "password: !vault\n  |-\n  synthetic_marker",
            "password: &value\n  synthetic_marker",
            "password: &value # from config\n  synthetic_marker",
            "password:\n    synthetic_marker",
            "password = (\n  'synthetic_marker'\n)",
            "DB_PASSWORD=$(cat <<'EOF'\nsynthetic_marker\nEOF\n)",
            "TOKEN=$'open\nsynthetic_marker'",
            "DB_PASSWORD=prefix'open\nsynthetic_marker'",
            "export 'TOKEN=one' PASSWORD='open\nsynthetic_marker'",
            "export 'TOKEN=one' PASSWORD='open; key=two\nsynthetic_marker'",
            "export 'other=x TOKEN=one' PASSWORD='open\nsynthetic_marker'",
            "user's TOKEN='open\nsynthetic_marker'",
            "curl -H'Accept: */*' --data-urlencode password='open\nsynthetic_marker'",
            "password = 'one'; workers = 12 // 2; token = (\n 'synthetic_marker'\n)",
            "password: prefix \"open\nsynthetic_marker\"",
            "TOKEN='open\nsynthetic_marker'",
            "password: \"open\nsynthetic_marker\"",
            "password: \"open\\\"\nsynthetic_marker\"",
            "password: 'it''s\n  synthetic_marker'",
            "DB_PASSWORD='it'\\''s\nsynthetic_marker'",
            "mysql '-pit'\\''s\nsynthetic_marker'",
            "DB_PASSWORD=\"\\\nsynthetic_marker\"",
            "DB_PASSWORD=prefix\\\nsynthetic_marker",
            "docker login -u example -p \\\nsynthetic_marker",
            "mysql -p'open\nsynthetic_marker'",
            "mysql -pone; n=12 // 2; mysql -p'open\nsynthetic_marker'",
            "mysql '-popen\nsynthetic_marker'",
            "token = \"\"\"value\nsynthetic_marker\"\"\"",
            "password = \"\"\"a \"literal\nsynthetic_marker\"\"\"",
            "db --password \\\n  synthetic_marker",
        ] {
            let event = Transcript::default().event(json!({
                "type":"response_item",
                "payload":{"type":"function_call_output","call_id":"one","output":output}
            }));
            assert_eq!(event["body"], "[redacted]");
        }
    }

    #[test]
    fn keeps_mysql_port_and_protocol_flags_searchable() {
        for command in ["mysql -P 3306", "mysql --protocol=TCP"] {
            let event = Transcript::default().event(json!({
                "type":"response_item",
                "payload":{"type":"function_call","call_id":"one","name":"exec_command","arguments":command}
            }));
            assert_eq!(event["body"], command);
        }
    }

    #[test]
    fn removes_credentials_from_commands_and_pasted_configuration() {
        for command in [
            "db --password synthetic_marker",
            "API_KEY=synthetic_marker",
            "export 'TOKEN=synthetic_marker' PASSWORD='second'",
            "export 'TOKEN=synthetic_marker'",
            "curl -H'Accept: */*' --data-urlencode password='synthetic_marker'",
            "export AWS_SECRET_ACCESS_KEY=synthetic_marker",
            "curl -u user:synthetic_marker https://example.test",
            "Authorization: Basic synthetic_marker",
            "SECRET_KEY=synthetic_marker",
            "STRIPE_SECRET_KEY=sk_live_synthetic_marker",
            "SECRET_KEY_BASE=synthetic_marker",
            "DB_PASS=synthetic_marker",
            "DB_PASSWORD=\"synthetic_marker\"",
            r#"{"token":"synthetic_marker","status":200}"#,
            r#"password: "synthetic_marker" # hidden"#,
            r#"password: "synthetic_marker" # owner's example"#,
            r#"const password = "synthetic_marker"; // owner's example"#,
            r#"connect(password='synthetic_marker')"#,
            r#"Config { token: "synthetic_marker".into() }"#,
            r#"A token: "synthetic_marker"."#,
            "password: !secret synthetic_marker",
            "token: &value synthetic_marker",
            "password: *synthetic_marker",
            r#"DB_PASSWORD='synthetic_marker' cargo test"#,
            "ENCRYPTION_KEY=synthetic_marker",
            r#""secretKey": "synthetic_marker""#,
            "sentry-cli --auth-token synthetic_marker",
            "aws configure set aws_secret_access_key synthetic_marker",
            "docker login -u owner -p synthetic_marker",
            "mysql -u root -psynthetic_marker",
            "mysql -u root '-psynthetic_marker!'",
            r#"mysql -u root "-psynthetic_marker!""#,
            "AIza0000000000000000000synthetic_marker",
        ] {
            let output = format!("cache_key=sample\n{command}\ntotal_tokens: 12");
            let result = Transcript::default().event(json!({
                "type":"response_item",
                "payload":{"type":"function_call_output","call_id":"one","output":output}
            }));
            assert_eq!(
                result["body"],
                "cache_key=sample\n[redacted]\ntotal_tokens: 12"
            );
            let event=Transcript::default().event(json!({
                "type":"response_item",
                "payload":{"type":"function_call","call_id":"call_1","name":"exec_command","arguments":json!({"cmd":command}).to_string()}
            }));
            assert!(!event.to_string().contains("synthetic_marker"));
        }
    }
}
