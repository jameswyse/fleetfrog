use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::output::redact_credentials;

static ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)
    (?:
    --(?:[\w-]+[-_])?(?:password|passphrase|token|(?:api|auth)[_-]?key|secret)\s+|
    aws\s+configure\s+set\s+aws_secret_access_key\s+|
    (?:(?:api|auth|access|private|encryption)[_-]?key|client-key-data|
    secret(?:[_-]?key(?:[_-]base)?)?|authorization|
    password|passwd|passphrase|(?:db|database|sql|smtp|ftp|ldap|admin|root|user)_pwd|
    token|cookie)["'\\\s]*[:=]|
    (?:^|[^a-z0-9]|\\[nrt])pass["'\\\s]*=["'\\\s]*\d*[^\s\d"'\\$(),;=>]
    )
    (?:\s*[!&]\S*)*
    "#,
    )
    .unwrap()
});

static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?x)
    (?i:-u|--user)\s+(?:[^\s:]*[^\s:\d][^\s:]*:\S|\d+:\d*[^\s\d"'\\),;])|
    (?i:authorization)["'`\\\s\]]*[,=]\s*\\*["'`](?i:bearer|basic)\s+[\w+/]|
    (?:(?:^|[^A-Za-z0-9]|\\[nrt])[Pp]ass|[_-]PASS|["']PASS\\*["'])["'\\\s]*(?:
    (?::|=>)\s*\\*["'][^\s"'\\,;)}\]]|
    :\s*(?:[A-Za-z]{16}|[A-Za-z][^\s"'\\]*\d|\d[^\s"'\\,;)}\]]*[A-Za-z]|
    [^\s"'\\A-Za-z0-9][^\s"'\\]*(?:[A-Za-z][^\s"'\\]*\d|\d[^\s"'\\]*[A-Za-z])))|
    (?:^|[^A-Za-z0-9]|\\[nrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2}|\[[0-9;?]*[A-Za-z])(?:
    sk-(?:[a-z_-]*[A-Z0-9][A-Za-z0-9_-]{8}|[a-z]{20})|
    xai-[A-Za-z0-9]{20}|sk_(?:live|test)_[A-Za-z0-9]{16}|
    gh[pousr]_[A-Za-z0-9_]{12}|github_pat_|glpat-[A-Za-z0-9_-]{12}|
    npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{34}|tskey-[a-z]+-|
    AIza[A-Za-z0-9_-]{35}|ya29\.|AKIA[A-Z0-9]{16}|xox[baprs]-|xapp-[0-9]-|
    eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)
    "#,
    )
    .unwrap()
});

static ENCODED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)bearer\s+[a-z0-9_.~+/|-]{9,}|(?:basic\s+|"auth\\*"\s*:\s*\\*")[a-z0-9+/]{8,}=*"#,
    )
    .unwrap()
});

static NETRC_ENTRY: LazyLock<Regex> = LazyLock::new(|| {
    let gap = r"(?:\\[nrt]|[^A-Za-z])+";
    Regex::new(&format!(
        r#"machine{gap}[^\s\\]*\.[^\s\\]*{gap}login{gap}[^\s\\]+{gap}password(?:\s|\\+[nrt])+(?:\\*"[^"\\\n]+|[^\s\\"]+)"#
    ))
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
    let mut last = 0..0;
    for key in PASSWORD_FLAG
        .find_iter(line)
        .chain(ASSIGNMENT.find_iter(line))
    {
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

fn has_credential(line: &str) -> bool {
    ASSIGNMENT.is_match(line)
        || CREDENTIAL.is_match(line)
        || PASSWORD_FLAG.is_match(line)
        || ENCODED.find_iter(line).any(|found| {
            found
                .as_str()
                .contains(|c: char| c == '=' || c.is_ascii_digit())
        })
}

pub(super) fn clean(text: &str) -> String {
    if text.contains("PRIVATE KEY-----") {
        return "[redacted]".into();
    }
    let mut result = String::new();
    for line in NETRC_ENTRY
        .replace_all(text, "[redacted]")
        .split_inclusive('\n')
    {
        if has_credential(line) {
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
            && !has_credential(s)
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
            "cd ~/code/reduxapp-2 && npm test",
            "holiday/playa29.png",
            "highs_and_lows_chart_data",
            "Set the password before you login.",
            "Enter your login and password to continue.",
            "SSH to the machine and login without password prompts.",
            "Password reset",
            "First pass: outline the parser. Second pass: fill in the tests.",
            "The importer doesn't lose sessions now. All tests pass: hub, agent and web.",
            "PASS: tests/parser2.sh",
            "pass=0; fail=0",
            "PASS=$((PASS+1))",
            "if (pass === total) finish();",
            "- Pass: 12",
            r#"{"content":"case \"pass\":"}"#,
            "- Pass:\n- Watering\n- Pruning",
            "Results (pass: 12/14, fail: 2)",
            r#"{"pass": true, "reason": "ripe"}"#,
            r#"{"stdout":"done\npass: 12\nfail: 0"}"#,
            r#"{"command":"docker run --user 1000:1000"}"#,
            "a basic python3.12 setup",
            "basic react-router-v6 setup",
            "OLD_PWD=$(pwd)",
            "script_pwd = os.getcwd()",
            "headers.set('Authorization', `Bearer ${token}`);",
            "{pass:12,fail:0}",
            "tests.filter(pass => pass.ok)",
            "'pass' => 12,",
            "'pass' => true,",
            "PASS: 12 tests",
            r#"echo "PASS: parser2""#,
            "results.filter(pass => pass.score>=0.5)",
            r#"{"PASS": 12}"#,
            r#"allowedHeaders: ["Authorization", "Content-Type"]"#,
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
            "username: robin pass: hunter2",
            "Admin Pass: 2026!orchard",
            "  pass: hunter2 # main",
            "  pass: abcdefghijklmnop",
            "SMTP_PASS: hunter2",
            r#"DB_PASS: "orchard""#,
            r#"{"env":{"SMTP_PASS":"hunter2"}}"#,
            r#"{"PASS":"hunter2"}"#,
            "MAIL_PASS: Tr0ub4dor&3",
            "'pass' => 'orchard'",
            r#":pass => "orchard""#,
            "pass: P@ss,word1",
            "pass: aB,c9dE",
            "pass: }k2Fq9xZ",
            "pass: ;2orchard",
            r#"{"machine":"example.test","login":"robin","password":"two words"}"#,
            r#"{"content":"curl\nBearer abc123def456"}"#,
            "Bearer 7Kqwertyuiopasdfghjklzxcvb",
            r#"req.Header.Set("Authorization", "Bearer orchard-admin-token")"#,
            r#"headers.set(\\\"Authorization\\\", \\\"Basic cm9iaW46aHVudGVy\\\")"#,
            "Bearer 3|AbCdEf0123456789",
            "Bearer abcd1234efgh",
            "Basic cm9iaW46aHVudGVyMg==",
            r#"{"name":"Authorization","value":"Basic cm9iaW46aHVudGVy"}"#,
            "curl -u 123456:AbCdEf0123456789 https://example.test",
            "curl -u 123456:12-ab-34 https://example.test",
            "\u{1b}[32msk-proj-AbCdEf0123456789AbCdEf0123456789",
            "\u{1b}[Ksk-proj-AbCdEf0123456789AbCdEf0123456789",
            "\u{1b}[33mghp_AbCdEf0123456789AbCdEf0123456789abcd",
            r#"{"url":"https://example.test/?key\u003dsk-proj-AbCdEf0123456789"}"#,
            "https://example.test/?key%3Dsk-proj-AbCdEf0123456789",
        ] {
            assert_eq!(clean(text), "[redacted]");
        }
    }

    #[test]
    fn removes_only_the_entry_from_a_netrc_file() {
        for (text, cleaned) in [
            (
                "Saved:\nmachine example.test\n  login robin\n  password hunter2\nDone",
                "Saved:\n[redacted]\nDone",
            ),
            (
                r#"{"path":"/x/.netrc","content":"machine example.test\nlogin robin\npassword hunter2\n"}"#,
                r#"{"path":"/x/.netrc","content":"[redacted]\n"}"#,
            ),
            (
                r#"{\"content\":\"machine example.test\\n  login robin\\n  password hunter2\"}"#,
                r#"{\"content\":\"[redacted]\"}"#,
            ),
            (
                "1\tmachine example.test\n2\t  login robin\n3\t  password hunter2\n4\t",
                "1\t[redacted]\n4\t",
            ),
            (
                "+machine example.test\n+  login robin\n+  password hunter2",
                "+[redacted]",
            ),
            (
                "machine one.test login robin password 2468\nmachine two.test login robin password hunter2",
                "[redacted]\n[redacted]",
            ),
            (
                "machine one.test login robin password \"orchard nine\"\nDone",
                "[redacted]\"\nDone",
            ),
            (
                r#"{"content":"machine one.test login robin password \"orchard nine\"\nDone"}"#,
                r#"{"content":"[redacted]\"\nDone"}"#,
            ),
        ] {
            assert_eq!(clean(text), cleaned);
        }
    }
}
