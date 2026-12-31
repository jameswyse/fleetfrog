use std::borrow::Cow;
use std::sync::LazyLock;

use regex::{Match, Regex};
use serde_json::Value;

use crate::time::Utc;

static KNOWN_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)
        (?P<before>
            ^|[^A-Za-z0-9]|\\[bfnrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2}|
            \[(?:[0-9;?:]+[A-Za-z]|[mK])|(?:\x1b|\\(?:u001[bB]|x1[bB]|033|e))(?:\[[A-Za-z]|\([A-Z0-9])
        )
        (?:
            sk-(?:[a-z_-]*[A-Z0-9][A-Za-z0-9_-]{8}|[a-z]{20})|
            xai-[A-Za-z0-9]{20}|sk_(?:live|test)_[A-Za-z0-9]{16}|
            gh[pousr]_[A-Za-z0-9_]{12}|github_pat_[A-Za-z0-9_]{12}|glpat-[A-Za-z0-9_-]{12}|
            npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{34}|tskey-[a-z]+-[A-Za-z0-9]|
            AIza[A-Za-z0-9_-]{35}|ya29\.[A-Za-z0-9_-]|AKIA[A-Z0-9]{16}|
            xox[baprs]-[A-Za-z0-9]|xapp-[0-9]-[A-Za-z0-9]|AGE-SECRET-KEY-1[A-Z0-9]|
            eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.|
            fft[12]_[A-Za-z0-9_-]{12}|M[A-Za-z0-9+/_-]{2}CAQ[AE]w[A-Za-z0-9+/_-]{40}
        )
        [A-Za-z0-9_.-]*",
    )
    .unwrap()
});

const PASSWORD: &str = "password|passwd|passphrase|\
    (?:db|database|sql|smtp|mail|ftp|ldap|admin|root|user)_(?:pwd|pass)";

const VALUE: &str = r#"[^\s"'`\\(){}\[\]<>,;$&\x1b]"#;

static QUOTED_PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?x)
        (?P<before>
            (?:
                (?i:{PASSWORD})\\*["'`]?(?:[\ \t]*(?:=>|:?=)|:)|
                --(?:password|passphrase)[\ \t]
            )
            [\ \t]*\\*["']
        )
        [{VALUE}--[/.~|\-+]](?:{VALUE}|\ ){{5,}}
        (?P<after>\\*["'])"#
    ))
    .unwrap()
});

static UNQUOTED_PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
    let environment = PASSWORD.to_uppercase();

    Regex::new(&format!(
        r#"(?x)
        (?P<before>(?:{environment}|(?-u:\b)KEY)=|--(?:password|passphrase)[\ \t=]+)
        [{VALUE}--[/.~|\-%=]][{VALUE}--[.]]{{9,}}
        (?P<after>[\s"'`\\;&|)]|$)"#
    ))
    .unwrap()
});

fn word_with_letter_and_digit_after(before: &str) -> String {
    format!(
        "(?x)(?P<before>{before})
        (?:[{VALUE}--[/.~]]{VALUE}*)?
        (?:[A-Za-z]{VALUE}*[0-9]|[0-9]{VALUE}*[A-Za-z]){VALUE}*"
    )
}

static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&word_with_letter_and_digit_after(&format!(
        r#"(?i:
            (?:
                (?:api|auth|access|private|encryption)[_-]?key|client-key-data|
                secret(?:[_-]?key(?:[_-]base)?)?|token|{PASSWORD}|
                authorization|["']auth
            )
            \\*["'`]?[\ \t]*(?:=>|:?=|:)[\ \t]*|
            --(?:[a-z-]+[_-])?(?:password|passphrase|token|(?:api|auth)[_-]?key|secret)[\ \t]+|
            (?-iu:\b(?:[A-Z0-9]+_)*KEY)=|
            (?:aws_secret_access_key|authorization[^a-z0-9]{{1,8}}basic|bearer)[\ \t]+|
            (?-i:-u|--user)[\ \t]+["']?[^\s:]+:
        )(?:\\*["'`])?"#
    )))
    .unwrap()
});

static PASSWORD_FLAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&word_with_letter_and_digit_after(
        r#"(?:
            docker[\ \t]+login(?:[^\n\\|&;]|\\+["']){0,200}?[\ \t]-p[\ \t]+|
            mysql(?:[^\n\\|&;]|\\+["']){0,200}?[\ \t]\\*["']?-p
        )(?:\\*["'])?"#,
    ))
    .unwrap()
});

static URL_PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?x)
        (?P<before>://[^\s/?\#:@"'`\\(){{}}<>,;&]*:)
        (?:
            [{VALUE}--[/?\#|]]+|
            [0-9]*[{VALUE}--[/?\#|@0-9]][^\s/?\#@"'`\\<>\x1b]*
        )
        (?P<after>@)"#
    ))
    .unwrap()
});

static COOKIES: LazyLock<Regex> = LazyLock::new(|| {
    let first = word_with_letter_and_digit_after(
        r#"(?i:cookie)\\*["']?[\ \t]*:[\ \t]*(?:\\*["'])?
        (?:[^\s"'\\;]+;[\ \t]*)*?[^\s"'\\=;]+="#,
    );
    let others = r#"[^\s"'\\;]*(?:;[\ \t]*[^\s"'\\;]+)*"#;
    Regex::new(&(first + others)).unwrap()
});

const REDACTED: &str = "[redacted]";

fn credentials() -> [&'static Regex; 7] {
    [
        &KNOWN_TOKEN,
        &QUOTED_PASSWORD,
        &UNQUOTED_PASSWORD,
        &URL_PASSWORD,
        &NAMED,
        &PASSWORD_FLAG,
        &COOKIES,
    ]
}

static KEY_MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)
        (?:-----(?P<name>BEGIN|END)\ (?:[A-Z0-9]+\ )*)?
        PRIVATE\ KEY(?:\ BLOCK)?-----",
    )
    .unwrap()
});

static KEY_DATA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[A-Za-z0-9+/=]{40}|[A-Za-z+/=]{0,39}[0-9+][A-Za-z0-9+/=]{0,39}").unwrap()
});

static FIRST_KEY_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\s|\\[nr])+[A-Za-z0-9+/=]{16}").unwrap());

static LAST_KEY_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[A-Za-z0-9+/=]{16}(?:\s|\\[nr])+$").unwrap());

const LINE_BREAKS: [char; 3] = ['\n', '\r', '\\'];
const KEY_REACH: usize = 256;
const SHORTEST_KEY_DATA: usize = 16;

fn has_key_data(text: &str) -> bool {
    KEY_DATA
        .find_iter(text)
        .any(|data| data.len() >= SHORTEST_KEY_DATA)
}

fn key_follows(text: &str) -> bool {
    let near = &text[..text.floor_char_boundary(KEY_REACH)];

    FIRST_KEY_LINE.is_match(near) || has_key_data(near)
}

fn key_precedes(text: &str) -> bool {
    let near = &text[text.ceil_char_boundary(text.len().saturating_sub(KEY_REACH))..];

    LAST_KEY_LINE.is_match(near) || has_key_data(near)
}

fn holds_a_key(between_markers: &str) -> bool {
    between_markers.starts_with(LINE_BREAKS) || has_key_data(between_markers)
}

fn without_private_keys(text: &str) -> Cow<'_, str> {
    if !text.contains("PRIVATE KEY") {
        return Cow::Borrowed(text);
    }

    let mut kept = String::new();
    let mut from = 0;
    let mut opened: Option<Match> = None;

    for marker in KEY_MARKER.captures_iter(text) {
        let whole = marker.get(0).unwrap();
        let after = &text[whole.end()..];

        match (marker.name("name").map(|name| name.as_str()), opened) {
            (Some("END"), Some(opening)) => {
                if holds_a_key(&text[opening.end()..whole.start()]) {
                    kept.push_str(&text[from..opening.start()]);
                    kept.push_str(REDACTED);
                    from = whole.end();
                }
                opened = None;
            }
            (Some("END"), None) => {
                if key_precedes(&text[from..whole.start()]) {
                    kept.push_str(REDACTED);
                    from = whole.end();
                }
            }
            (Some(_), Some(opening)) if key_follows(&text[opening.end()..whole.start()]) => (),
            (Some(_), _) => opened = Some(whole),
            (None, None) if after.starts_with(LINE_BREAKS) && key_follows(after) => {
                opened = Some(whole);
            }
            _ => (),
        }
    }

    match opened {
        Some(opening) if holds_an_opened_key(&text[opening.start()..]) => {
            kept.push_str(&text[from..opening.start()]);
            kept.push_str(REDACTED);
        }
        _ if from == 0 => return Cow::Borrowed(text),
        _ => kept.push_str(&text[from..]),
    }

    Cow::Owned(kept)
}

fn holds_an_opened_key(text: &str) -> bool {
    KEY_MARKER
        .find_iter(text)
        .any(|marker| key_follows(&text[marker.end()..]))
}

pub(super) fn clean(text: &str) -> String {
    let mut cleaned = without_private_keys(text).replace('\0', "�");
    for credential in credentials() {
        if let Cow::Owned(redacted) =
            credential.replace_all(&cleaned, "${before}[redacted]${after}")
        {
            cleaned = redacted;
        }
    }
    cleaned
}

pub(super) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 256
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))
            && !credentials()
                .into_iter()
                .any(|credential| credential.is_match(s))
    })
}

pub(super) fn instant(value: &Value) -> Option<Utc> {
    value
        .as_i64()
        .filter(|ms| (0..=253_402_300_799_999).contains(ms))
        .map(Utc::from_millis)
}

pub(super) fn call_id(value: &Value, tool: &str) -> Option<String> {
    let id = value.as_str()?;

    if id.contains('|') {
        return Some(format!("{tool}:{}", crate::sha256_hex(id.as_bytes())));
    }
    identifier(value).map(str::to_owned)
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

pub(super) fn is_token_count(count: u64) -> bool {
    count <= 9_007_199_254_740_991
}

pub(super) fn tokens(row: &Value, key: &str) -> Option<u64> {
    row[key].as_u64().filter(|count| is_token_count(*count))
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use rcgen::{KeyPair, PKCS_ED25519};
    use serde_json::json;

    use super::clean;
    use crate::transfer::identity::{Identity, create_code};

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
            "connect({ password: options.password, user })",
            "password: databasePassword",
            r#"getpass("Password: ") or fail("No password given")"#,
            "PASSWORD=getPassword()",
            "PGPASSWORD=$DB_PASSWORD psql",
            "DB_PASSWORD=<your password>",
            "MYSQL_ALLOW_EMPTY_PASSWORD=yes",
            r#"{ first_pass: "optimise", second_pass: "inline calls" }"#,
            "options='--username --password --no-auth-cache'",
            "psql --no-password orchard",
            "-p, --password string   Password or access token",
            "Use --password instead of -p.",
            "DB_PASSWORD=undefined",
            "if (DB_PASSWORD==undefined) {",
            "echo PASSWORD=%DB_PASSWORD%",
            "app.config.update(PASSWORD=settings.password)",
            r#""password="+password+"&user="+user"#,
            "aria-label={shown ? 'Hide password' : 'Show password'}",
            r#"autoComplete={isNew ? "new-password" : "current-password"}"#,
            "Use --password or sign in first.",
            "if token != current_token:\n    retry()",
            "cookie: string;",
            "request(path, { headers: { cookie: owner } })",
            "GH_TOKEN: ${{ secrets.TOKEN_2 }}",
            "headers.set('Authorization', `Bearer ${token2}`);",
            r#"allowedHeaders: ["Authorization", "X-Api2"]"#,
            "pip install -U git+https://example.test/orchard/repo2.git",
            "redis-cli -u redis://localhost:6379/0 ping",
            "sort -u\nerror: file2 not found",
            "PRIVATE_KEY=~/.ssh/id_ed25519",
            "docker run -d --name mysql -p 3306:3306/tcp",
            "docker exec mysql mkdir -p /var/lib/backup2",
            "mysql -u root -p orchard1",
            "def handler(cookie:str=None, other:int=0):",
            "Set these for the cookie:\n\nSESSION_COOKIE_AGE=3600s",
            r#"{"site":"https://orchard.test","owner":"robin@orchard.test"}"#,
            "<a href='https://orchard.test:8080'>robin@example.test</a>",
            "https://orchard.test:8080,robin@example.test",
            "| http://localhost:3000|robin@example.test|",
            "[ask-gpt4-anything]",
            "https://orchard.test/?next=https://app.test:8080&login=robin@example.test",
            "http://localhost:3000/users/@robin2",
            "https://x-access-token:${GH_TOKEN}@github.com/orchard/api",
            "https://git@github.com/orchard/api.git",
        ] {
            assert_eq!(clean(text), text);
        }
    }

    #[test]
    fn removes_a_linked_machines_code_and_private_key() {
        let earlier = KeyPair::generate_for(&PKCS_ED25519)
            .unwrap()
            .serialize_der();
        let earlier = format!("fft1_{}", URL_SAFE_NO_PAD.encode(earlier));

        for code in [create_code().unwrap(), earlier] {
            let machine = json!(Identity::join("kermit".into(), &code).unwrap());
            let saved = json!({ "code": code, "identity": machine }).to_string();
            let cleaned = clean(&saved);

            assert!(!cleaned.contains(&code));
            assert!(!cleaned.contains(machine["key"].as_str().unwrap()));
            assert!(cleaned.contains(machine["cert"].as_str().unwrap()));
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
            ("identity: ", "AGE-SECRET-KEY-1QPZRY9X8GF2TVDW0S3JN54", ""),
            (
                r#"{"content":"{\"code\":\""#,
                "fft2_AbCdEf0123456789-_AbCdEf0123456789",
                r#"\",\"send\":[]}"}"#,
            ),
            (
                "echo ",
                "fft1_AbCdEf0123456789-_AbCdEf0123456789",
                " | fleetfrog agent files --join",
            ),
            (r"\b", "sk-proj-AbCdEf0123456789", r"\f"),
            ("\u{1b}(B", "sk-proj-AbCdEf0123456789", ""),
            (
                r#"{"output":"\u001b[32m"#,
                "sk-proj-AbCdEf0123456789",
                r#"\u001b[0m"}"#,
            ),
            (
                r"echo -e '\033[32m",
                "ghp_AbCdEf0123456789AbCdEf0123456789abcd",
                r"\e[0m'",
            ),
            (
                "^[[32m",
                "ghp_AbCdEf0123456789AbCdEf0123456789abcd",
                "^[[0m done",
            ),
            (
                "GH_TOKEN=^[[m^[[K",
                "ghp_AbCdEf0123456789AbCdEf0123456789abcd",
                "",
            ),
            ("\u{1b}[32mTOKEN=", "hunter2", "\u{1b}[0m done"),
            (
                "https://example.test/cb?access_token=",
                "abc123",
                "&token_type=bearer&expires_in=3600",
            ),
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
            ("db --password ", "correct-horse", " --verbose"),
            ("db --password '", "correct horse", "' --verbose"),
            ("PGPASSWORD=", "correct-horse", " psql -h db.test"),
            ("POSTGRES_PASSWORD=", "correcthorse!", "\nWORKERS=4"),
            ("  password: '", "correct horse battery", "' # main"),
            (r#"{"password":""#, "correct horse 1", r#"","status":200}"#),
            (r#"{\"dbPassword\": \""#, "correct-horse", r#"\"}"#),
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
                r#"{"cmd":"docker login -u \"robin\" -p \""#,
                "hunter2",
                r#"\" example.test"}"#,
            ),
            (
                r#"{"cmd":"mysql -u \"robin\" -p"#,
                "hunter2",
                r#" orchard"}"#,
            ),
            (
                "curl -H 'Cookie: theme=dark; session=",
                "abc123; id=robin",
                "' https://example.test",
            ),
            (
                "Set-Cookie: session=",
                "abc123; Path=/; HttpOnly",
                "\nAccept: */*",
            ),
            ("postgres://robin:", "p@ss+word", "@db.test:5432/orchard"),
            (
                "postgres://robin:",
                "p$ss&w0rd,(x)",
                "@db.test:5432/orchard",
            ),
            ("redis://:", "hunter2", "@localhost:6379/0"),
            ("cloning https://robin:", "orchard", "@example.test/api.git"),
            (
                "git clone https://x-access-token:",
                "hunter2",
                "@example.test/orchard/api.git",
            ),
        ] {
            assert_eq!(
                clean(&format!("{before}{credential}{after}")),
                format!("{before}[redacted]{after}")
            );
        }
    }

    #[test]
    fn removes_both_passwords_from_one_command() {
        assert_eq!(
            clean("mysql -u root --password=hunter2 -h db.test -phunter3 orchard"),
            "mysql -u root --password=[redacted] -h db.test -p[redacted] orchard"
        );
    }

    #[test]
    fn cleans_a_long_line_of_credentials_quickly() {
        for repeated in [
            "docker login mysql -pa1 ",
            "login:token=a1,",
            "mysql docker login -p a1 ",
            "cookie: a; token=a1 ",
            r#"{"login":"robin","email":"robin@example.test","api_key":"k3y4abc9"},"#,
            r#"password: "correct horse "#,
            "PASSWORD=orchards,",
            "--password 'orchard ",
        ] {
            let started = Instant::now();
            clean(&repeated.repeat(200_000 / repeated.len()));
            assert!(started.elapsed() < Duration::from_secs(10), "{repeated}");
        }
    }

    const KEY_LINE: &str = "MC4CAQAwBQYDK2VwBCIEIAbCdEf0123456789AbCdEf0123456789AbCdEf01234";

    #[test]
    fn removes_a_private_key_and_keeps_the_text_around_it() {
        for kind in ["", "OPENSSH ", "RSA "] {
            let begin = format!("-----BEGIN {kind}PRIVATE KEY-----");
            let end = format!("-----END {kind}PRIVATE KEY-----");
            let short = format!("{begin}\nAbCd\n{end}");
            let long = format!("{begin}\n{KEY_LINE}\n{KEY_LINE}\n{end}");
            let escaped = long.replace('\n', "\\n");

            for key in [&short, &long, &escaped] {
                for (text, cleaned) in [
                    (format!("Saved:\n{key}\nDone"), "Saved:\n[redacted]\nDone"),
                    (
                        format!("{key} and {key}, twice"),
                        "[redacted] and [redacted], twice",
                    ),
                ] {
                    assert_eq!(clean(&text), cleaned);
                }
            }
        }
    }

    #[test]
    fn removes_what_is_left_of_a_private_key_that_was_cut() {
        let begin = "-----BEGIN PGP PRIVATE KEY BLOCK-----";
        let end = "-----END PGP PRIVATE KEY BLOCK-----";

        for (text, cleaned) in [
            (
                format!("$ cat key\n{begin}\n\n{KEY_LINE}\n{KEY_LINE}"),
                "$ cat key\n[redacted]",
            ),
            (
                format!("{KEY_LINE}\n{KEY_LINE}\n{end}\nDone"),
                "[redacted]\nDone",
            ),
            (
                format!("RIVATE\n{begin}\nMIIEvQIBADANBgkqhkiG"),
                "RIVATE\n[redacted]",
            ),
            (
                format!("GIN PRIVATE KEY-----\n{KEY_LINE}\nMore"),
                "GIN [redacted]",
            ),
            (
                format!("{begin}\n{KEY_LINE}\n{end}\n{begin}\n{KEY_LINE}"),
                "[redacted]\n[redacted]",
            ),
            (
                format!("{begin}\n{KEY_LINE}\n{begin}\n{KEY_LINE}\n{end}\nDone"),
                "[redacted]\nDone",
            ),
            (
                format!("Look for {begin} first.\n{begin}\n{KEY_LINE}\n{end}\nDone"),
                "Look for -----BEGIN PGP PRIVATE KEY BLOCK----- first.\n[redacted]\nDone",
            ),
        ] {
            assert_eq!(clean(&text), cleaned, "{text}");
        }
    }

    #[test]
    fn keeps_text_that_only_names_a_private_key() {
        for text in [
            "Look for PRIVATE KEY----- in the file.",
            r#"if text.contains("PRIVATE KEY-----") || text.contains("PRIVATE KEY BLOCK-----") {"#,
            "A key starts with -----BEGIN PRIVATE KEY----- on its own line.",
            "The file has no -----END RSA PRIVATE KEY----- line, so generateReplacementKeyPair runs.",
            "grep -rn 'BEGIN OPENSSH PRIVATE KEY-----' orchard",
            "The PRIVATE KEY is on the server.",
            "It runs from -----BEGIN PRIVATE KEY----- to -----END PRIVATE KEY-----, both included.",
        ] {
            assert_eq!(clean(text), text);
        }
    }

    #[test]
    fn finds_the_keys_in_a_long_text_quickly() {
        for repeated in [
            "-----BEGIN PRIVATE KEY----- ",
            "-----END PRIVATE KEY----- ",
            "PRIVATE KEY-----\n",
            "-----BEGIN A A A A A A A ",
        ] {
            let started = Instant::now();
            clean(&repeated.repeat(500_000 / repeated.len()));
            assert!(started.elapsed() < Duration::from_secs(10), "{repeated}");
        }
    }
}
