use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value, json};

use crate::output::redact_credentials;
use crate::time::Utc;

static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)
    (?P<assignment>(?:
    --(?:[\w-]+[-_])?(?:password|token|api[_-]?key|secret)\s+|
    aws\s+configure\s+set\s+aws_secret_access_key\s+|
    authorization\s*[:=]|
    (?:(?:api|access|private|encryption)[_-]?key|secret(?:[_-]?key(?:[_-]base)?)?|
    password|passwd|(?:^|[^a-z0-9])pass|token|cookie)["'\\\s]*[:=])
    (?:\s*[!&]\S*)*)|
    (?:-u|--user)\s+\S+:\S+|bearer\s+\S|basic\s+[A-Za-z0-9+/]{8}|
    AIza[A-Za-z0-9_-]{35}|sk_(?:live|test)_[A-Za-z0-9]+|
    sk-[A-Za-z0-9_-]{12}|gh[pousr]_[A-Za-z0-9_]{12}|github_pat_|AKIA[A-Z0-9]{16}|xox[baprs]-|
    eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.
    "#,
    )
    .unwrap()
});

static PASSWORD_FLAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:docker\s+login|mysql)(?:\s+\S+)*?\s+\\?["']?(?-i:-p)"#).unwrap()
});

fn starts_block(value: &str) -> bool {
    let scalar = value.trim_start();
    scalar.is_empty()
        || scalar.starts_with(['#', '|', '>', '\\'])
        || scalar.starts_with("<<")
        || scalar.starts_with("\"\"\"")
        || scalar.starts_with("'''")
}

fn credential_continues(line: &str) -> bool {
    let assignments = SECRET
        .captures_iter(line)
        .filter_map(|m| m.name("assignment"));
    let mut last = 0..0;
    for key in PASSWORD_FLAG.find_iter(line).chain(assignments) {
        if starts_block(&line[key.end()..]) {
            return true;
        }
        if key.end() > last.end {
            last = key.range();
        }
    }
    if last.is_empty() {
        return false;
    }
    let start = line[..last.start].rfind(char::is_whitespace).unwrap_or(0);
    line.trim_end().ends_with('\\')
        || open_expression(line, last.end)
        || (start > 0 && open_expression(&line[start..], last.end - start))
}

fn open_expression(line: &str, value_start: usize) -> bool {
    let mut chars = line.char_indices();
    let mut quote = None;
    let mut depth = 0usize;
    while let Some((i, ch)) = chars.next() {
        match ch {
            '\\' => {
                chars.next();
            }
            _ if quote == Some(ch) => quote = None,
            _ if quote.is_some() => (),
            '#' | '/'
                if i >= value_start
                    && line[..i].ends_with(char::is_whitespace)
                    && (ch == '#' || line[i..].starts_with("//")) =>
            {
                break;
            }
            '"' | '\'' => quote = Some(ch),
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ => (),
        }
    }
    quote.is_some() || depth > 0
}

fn clean(text: &str) -> String {
    if text.contains("PRIVATE KEY-----") {
        return "[redacted]".into();
    }
    let mut result = String::new();
    for line in text.split_inclusive('\n') {
        if SECRET.is_match(line) || PASSWORD_FLAG.is_match(line) {
            result.push_str("[redacted]");
            if credential_continues(line) {
                break;
            }
            if line.ends_with('\n') {
                result.push('\n');
            }
        } else {
            result.push_str(&redact_credentials(line));
        }
    }
    result.replace('\0', "�")
}

fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 256
            && !SECRET.is_match(s)
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))
    })
}

fn content(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        return Some(clean(text));
    }
    let mut text = Vec::new();
    let mut found = false;
    for item in value.as_array()? {
        if matches!(
            item["type"].as_str(),
            Some("input_text" | "output_text" | "text")
        ) && let Some(body) = item["text"].as_str()
        {
            found = true;
            text.push(body);
        } else {
            text.push("[omitted]");
        }
    }
    found.then(|| clean(&text.join("\n")))
}

fn counts(row: &Value) -> Option<Value> {
    let number = |key: &str| row[key].as_u64().filter(|n| *n <= 9_007_199_254_740_991);
    Some(json!({
        "input": number("input_tokens")?,
        "output": number("output_tokens")?,
        "cached": number("cached_input_tokens"),
        "reasoning": number("reasoning_output_tokens"),
    }))
}

#[derive(Default)]
pub struct Transcript {
    model: Option<String>,
    turn: Option<String>,
}

impl Transcript {
    pub fn event(&mut self, row: Value) -> Value {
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
                    json!({
                        "kind": "usage",
                        "request": identifier(&payload["request_id"]),
                        "total": total,
                        "last": last,
                    })
                })
            }
            Some("event_msg") => Some(json!({"kind": "notice"})),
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
    use serde_json::json;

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
