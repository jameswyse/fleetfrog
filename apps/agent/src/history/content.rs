use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::output::redact_credentials;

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
    (?:sk|xai)-[A-Za-z0-9_-]{12}|gh[pousr]_[A-Za-z0-9_]{12}|github_pat_|AKIA[A-Z0-9]{16}|xox[baprs]-|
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
