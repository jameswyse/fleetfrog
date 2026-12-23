use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::output::redact_credentials;

static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)
    (?P<assignment>(?:
    --(?:[\w-]+[-_])?(?:password|passphrase|token|(?:api|auth)[_-]?key|secret)\s+|
    aws\s+configure\s+set\s+aws_secret_access_key\s+|
    (?:(?:api|auth|access|private|encryption)[_-]?key|client-key-data|
    secret(?:[_-]?key(?:[_-]base)?)?|authorization|
    password|passwd|passphrase|_pwd|token|cookie)["'\\\s]*[:=]|
    (?:^|[^a-z0-9]|\\[nrt])pass["'\\\s]*=|
    (?:^|[^a-z0-9\s]|\\[nrt])\s*pass["'\\\s]*:)
    (?:\s*[!&]\S*)*)|
    (?:-u|--user)\s+[^\s:]*[^\s:\d][^\s:]*:\S+|
    (?-u:\b)login\s+\S+\s+password\s+\S|
    (?-u:\b)(?:bearer|basic)\s+[\w.~+/-]{8,}\d|
    "auth\\?"\s*:\s*\\?"[a-z0-9+/]{8,}[0-9=]|
    (?:(?-u:\b)|\\[nrt])(?-i:
    (?:sk|xai)-(?:[a-z_-]*[A-Z0-9][A-Za-z0-9_-]{8}|[a-z]{20})|sk_(?:live|test)_[A-Za-z0-9]|
    gh[pousr]_[A-Za-z0-9_]{12}|github_pat_|glpat-[A-Za-z0-9_-]{12}|
    npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{34}|tskey-[a-z]+-|
    AIza[A-Za-z0-9_-]{35}|ya29\.|AKIA[A-Z0-9]{16}|xox[baprs]-|xapp-[0-9]|
    eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)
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

pub(super) fn clean(text: &str) -> String {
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

pub(super) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 256
            && !SECRET.is_match(s)
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))
    })
}

pub(super) fn content(value: &Value) -> Option<String> {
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

pub(super) fn tokens(row: &Value, key: &str) -> Option<u64> {
    row[key].as_u64().filter(|n| *n <= 9_007_199_254_740_991)
}

#[cfg(test)]
mod tests {
    use super::clean;

    #[test]
    fn keeps_ordinary_text_that_resembles_a_credential() {
        for text in [
            "This is a basic implementation of the parser.",
            "It handles the basic responsibilities of the scheduler.",
            "basic internationalization support",
            "Basic Authentication and Bearer Authorization",
            "basic TypeScript implementation",
            "The bearer of this ticket gets one entry.",
            "pip install flask-sqlalchemy-utils",
            "Run the disk-usage-analyzer script first.",
            "cd ~/Projects/task-manager-backend && pnpm test",
            r#"{"file_path":"C:\\new\\task-manager-backend-12"}"#,
            "from conftest import flask_test_client",
            r#"<div class="sk-fading-circle">"#,
            "tests pass: 12, fail: 0",
            "docker run --user 1000:1000 orchard",
            "pwd=$(pwd)",
            "PWD=/home/robin/project",
            r#"{"auth": {"username": "robin"}}"#,
            r#"{"auth": "required"}"#,
            "from huggingface_hub import hf_hub_download",
            "echo $npm_config_registry",
            "Minsk-based-team-12345",
            "Set the password before you login.",
        ] {
            assert_eq!(clean(text), text);
        }
    }

    #[test]
    fn removes_credentials_wherever_they_start() {
        for text in [
            r#"{"file_path":"/x/.env","content":"OPENAI\nsk-proj-AbCdEf0123456789AbCdEf0123456789"}"#,
            r#"{"content":"line one\nghp_AbCdEf0123456789AbCdEf0123456789abcd"}"#,
            r#"{"content":"key:\tAKIAIOSFODNN7EXAMPLE"}"#,
            r#"{"content":"ONE=1\nPASS=hunter2"}"#,
            r#"{"content":"smtp:\n  pass: hunter2"}"#,
            "OPENAI_API=sk-proj-AbCdEf0123456789AbCdEf0123456789",
            r#"headers = {"Authorization": "Basic dXNlcjpwYXNz"}"#,
            r#"{\"Authorization\": \"Bearer devtoken\"}"#,
            r#"curl -H "X-Auth: Bearer abc123def456" https://example.test"#,
            "export PASS=hunter2",
            "  pass: hunter2",
            r#"{ user: "robin", pass: "hunter2" }"#,
            "smtp.pass = hunter2",
            "passphrase: hunter2",
            "DB_PWD=hunter2",
            "machine example.test login robin password hunter2",
            r#"{"auths":{"example.test":{"auth":"cm9iaW46aHVudGVyMg=="}}}"#,
            "client-key-data: LS0tLS1CRUdJTg==",
            "tailscale up --authkey tskey-auth-example",
            "tailscale up --auth-key=example",
            "tskey-client-example",
            "glpat-AbCdEf0123456789",
            "npm_AbCdEf0123456789AbCdEf0123456789AbCd",
            &format!("hf_{}", "abcdefghijklmnopq".repeat(2)),
            "xapp-1-A0123456789",
            "ya29.a0AbCdEf",
            "xai-abcdefghijklmnopqrstuvwxyz",
        ] {
            assert_eq!(clean(text), "[redacted]");
        }
    }
}
