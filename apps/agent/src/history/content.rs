use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::output::redact_credentials;

static KNOWN_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)
        (?P<before>^|[^A-Za-z0-9]|\\[nrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2}|\[[0-9;?]*[A-Za-z])
        (?:
            sk-(?:[a-z_-]*[A-Z0-9][A-Za-z0-9_-]{8}|[a-z]{20})|
            xai-[A-Za-z0-9]{20}|sk_(?:live|test)_[A-Za-z0-9]{16}|
            gh[pousr]_[A-Za-z0-9_]{12}|github_pat_[A-Za-z0-9_]{12}|glpat-[A-Za-z0-9_-]{12}|
            npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{34}|tskey-[a-z]+-[A-Za-z0-9]|
            AIza[A-Za-z0-9_-]{35}|ya29\.[A-Za-z0-9_-]|AKIA[A-Z0-9]{16}|
            xox[baprs]-[A-Za-z0-9]|xapp-[0-9]-[A-Za-z0-9]|AGE-SECRET-KEY-1[A-Z0-9]|
            eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.
        )
        [A-Za-z0-9_.-]*",
    )
    .unwrap()
});

static NAMED_CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    let character = r#"[^\s"'`\\(){}\[\]<>,;$]"#;
    Regex::new(&format!(
        r#"(?ix)
        (?P<before>
            (?:
                (?:
                    (?:api|auth|access|private|encryption)[_-]?key|client-key-data|
                    secret(?:[_-]?key(?:[_-]base)?)?|token|password|passwd|passphrase|
                    (?:db|database|sql|smtp|mail|ftp|ldap|admin|root|user)_(?:pwd|pass)|
                    authorization|["']auth
                )
                \\*["'`]?[\ \t]*(?:=>|:?=|:)|
                --(?:[a-z-]+[_-])?(?:password|passphrase|token|(?:api|auth)[_-]?key|secret)\s|
                aws_secret_access_key\s|
                authorization[^a-z0-9]{{1,8}}basic\s|
                bearer\s|
                (?:-u|--user)\s+[^\s:]+:|
                (?:docker\s+login|mysql)\s(?:[^\n\\|&;]*?\s)??["']?(?-i:-p)|
                login(?:\\[nrt]|[^a-z\\])+\S+?(?:\\[nrt]|[^a-z\\])+password\s
            )
            [\ \t]*(?:\\*["'`])?
        )
        {character}*(?:[a-z]{character}*[0-9]|[0-9]{character}*[a-z]){character}*"#
    ))
    .unwrap()
});

static COOKIES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(?P<before>cookie\\*["']?\s*:\s*(?:\\*["'])?)[^\s"'\\=;,]+=[^\s"'\\;]+(?:;\s*[^\s"'\\;]+)*"#,
    )
    .unwrap()
});

pub(super) fn clean(text: &str) -> String {
    if text.contains("PRIVATE KEY-----") || text.contains("PRIVATE KEY BLOCK-----") {
        return "[redacted]".into();
    }
    let mut cleaned = redact_credentials(text);
    for credential in [&KNOWN_TOKEN, &NAMED_CREDENTIAL, &COOKIES] {
        cleaned = credential
            .replace_all(&cleaned, "${before}[redacted]")
            .into_owned();
    }
    cleaned.replace('\0', "�")
}

pub(super) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 256
            && clean(s) == *s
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
            "Basic Authentication and Bearer Authorization",
            "The bearer of this ticket gets one entry.",
            "a basic python3.12 setup",
            "pip install flask-sqlalchemy-utils",
            "cd ~/Projects/task-manager-backend && pnpm test",
            r#"{"file_path":"C:\\new\\task-manager-backend-12"}"#,
            r#"<div class="sk-fading-circle">"#,
            "from huggingface_hub import hf_hub_download",
            "echo $npm_config_registry",
            "Minsk-based-team-12345",
            "holiday/playa29.png",
            "highs_and_lows_chart_data",
            "Tokens that start with github_pat_ or xoxb- are removed.",
            "docker run --user 1000:1000 -p 5432:5432 mysql",
            "git push -u origin HEAD:feature/v2",
            "mysql -P 3306 --protocol=TCP",
            "cache_key=sample2",
            "total_tokens: 12",
            "max_token=4096",
            "Set the password before you login.",
            "SSH to the machine and login without password prompts.",
            "Your password:\n1. Open Settings",
            r#"{"content":"Your password:\n1st, open Settings"}"#,
            "All tests pass: hub2, agent and web.",
            "PASS: tests/parser2.sh",
            "const pass = scene2();",
            r#"{"pass": true, "reason": "ripe"}"#,
            r#"{"auth": {"username": "robin2"}}"#,
            "export async function signIn(password: string, token: Token) {",
            r#"const token = Headers.get(headers, "authorization").pipe("#,
            "password = getpass()\nconnect(password=password)",
            r#"<input type="password" name="token" placeholder="Password">"#,
            "if token != current_token:\n    retry()",
            "cookie: string;",
            "request(path, { headers: { cookie: owner } })",
            "GH_TOKEN: ${{ secrets.TOKEN_2 }}",
            "headers.set('Authorization', `Bearer ${token2}`);",
            r#"allowedHeaders: ["Authorization", "X-Api2"]"#,
        ] {
            assert_eq!(clean(text), text);
        }
    }

    #[test]
    fn removes_a_credential_and_keeps_the_text_around_it() {
        for (before, credential, after) in [
            (
                r#"{"file_path":"/x/.env","content":"OPENAI\n"#,
                "sk-proj-AbCdEf0123456789AbCdEf0123456789",
                r#"\nDone"}"#,
            ),
            (
                r#"{"content":"line one\n"#,
                "ghp_AbCdEf0123456789AbCdEf0123456789abcd",
                r#""}"#,
            ),
            (
                "Uses ",
                "github_pat_AbCdEf0123456789_AbCdEf0123456789",
                ", which expires.",
            ),
            (r"key:\t", "AKIAIOSFODNN7EXAMPLE", ""),
            ("", "sk_live_AbCdEf0123456789", ""),
            ("", "glpat-AbCdEf0123456789", ""),
            ("", "npm_AbCdEf0123456789AbCdEf0123456789AbCd", ""),
            ("", &format!("hf_{}", "abcdefghijklmnopq".repeat(2)), ""),
            ("", "AIza0123456789AbCdEf0123456789AbCdEf012", ""),
            ("", "xapp-1-A0123456789", ""),
            ("", "xoxb-0123456789-AbCdEf", ""),
            ("", "ya29.a0AbCdEf", ""),
            ("", "xai-abcdefghijklmnopqrstuvwxyz", ""),
            (
                "",
                "eyJhbGciOiJub25lIn0.eyJzdWIiOiJyb2JpbiJ9.c2lnbmF0dXJl",
                " expired",
            ),
            ("tailscale up --authkey ", "tskey-auth-example", " --ssh"),
            (
                "\u{1b}[32m",
                "sk-proj-AbCdEf0123456789AbCdEf0123456789",
                "\u{1b}[0m",
            ),
            (
                r#"{"url":"https://example.test/?key\u003d"#,
                "sk-proj-AbCdEf0123456789",
                r#""}"#,
            ),
            (
                "https://example.test/?key%3D",
                "sk-proj-AbCdEf0123456789",
                "",
            ),
            ("db --password ", "hunter2", " --verbose"),
            ("sentry-cli --auth-token ", "hunter2", " releases list"),
            ("aws configure set aws_secret_access_key ", "hunter2", ""),
            ("export AWS_SECRET_ACCESS_KEY=", "hunter2", ""),
            ("export 'TOKEN=", "hunter2", "'"),
            ("API_KEY=", "hunter2", "\nWORKERS=4"),
            ("SECRET_KEY_BASE=", "hunter2", ""),
            ("DB_PASS=", "hunter2", " cargo test"),
            ("SMTP_PASS: ", "hunter2", ""),
            ("DB_PWD=", "hunter2", ""),
            ("Admin Password: ", "2026!orchard", ""),
            ("password: ", "P@ss:w0rd/+=", " # main"),
            ("passphrase: ", "hunter2", ""),
            ("client-key-data: ", "LS0tLS1CRUdJTg==", ""),
            (r#"{"token":""#, "hunter2", r#"","status":200}"#),
            (r#"{\"secretKey\": \""#, "hunter2", r#"\"}"#),
            (
                r#"{"auths":{"example.test":{"auth":""#,
                "cm9iaW46aHVudGVyMg==",
                r#""}}}"#,
            ),
            ("connect(password='", "hunter2", "', port=5432)"),
            ("'password' => '", "hunter2", "',"),
            (r#"password := ""#, "hunter2", r#"""#),
            (r#"headers = {"Authorization": "Bearer "#, "abc123", r#""}"#),
            (
                r#"headers.set("Authorization", "Basic "#,
                "cm9iaW46aHVudGVy",
                r#"")"#,
            ),
            ("Authorization: Basic ", "cm9iaW46aHVudGVy", "\nAccept: */*"),
            ("Authorization: ", "0123456789abcdef", ""),
            ("curl -u robin:", "hunter2", " https://example.test"),
            ("curl --user 'robin:", "hunter2", "' https://example.test"),
            ("docker login -u robin -p ", "hunter2", " example.test"),
            ("mysql -u robin -p", "hunter2", " orchard"),
            ("mysql -u robin '-p", "hunter2!", "'"),
            (
                "machine example.test login robin password ",
                "hunter2",
                "\nDone",
            ),
            (
                r"machine example.test\n  login robin\n  password ",
                "hunter2",
                r"\nDone",
            ),
            (
                "curl -H 'Cookie: ",
                "session=abc; theme=dark",
                "' https://example.test",
            ),
            (
                "Set-Cookie: ",
                "session=abc; Path=/; HttpOnly",
                "\nAccept: */*",
            ),
        ] {
            assert_eq!(
                clean(&format!("{before}{credential}{after}")),
                format!("{before}[redacted]{after}")
            );
        }
    }

    #[test]
    fn hides_a_whole_text_that_holds_a_private_key() {
        for kind in ["", "OPENSSH ", "RSA "] {
            let key =
                format!("-----BEGIN {kind}PRIVATE KEY-----\nAbCd\n-----END {kind}PRIVATE KEY-----");
            assert_eq!(clean(&format!("Saved:\n{key}\nDone")), "[redacted]");
        }
        assert_eq!(
            clean("AbCd\n-----END PGP PRIVATE KEY BLOCK-----"),
            "[redacted]"
        );
    }
}
