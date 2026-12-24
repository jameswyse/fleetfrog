use std::borrow::Cow;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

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
            eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.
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
        (?P<before>(?:{environment})=|--(?:password|passphrase)[\ \t=]+)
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

pub(super) fn clean(text: &str) -> String {
    if text.contains("PRIVATE KEY-----") || text.contains("PRIVATE KEY BLOCK-----") {
        return "[redacted]".into();
    }
    let mut cleaned = text.replace('\0', "�");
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
    use std::time::{Duration, Instant};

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
