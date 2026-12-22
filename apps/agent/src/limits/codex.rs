use std::collections::BTreeMap;
use std::io;

use serde::Deserialize;
use serde_json::{Value, json};

use super::program::{Home, Program};
use super::{Reading, account_key, decode};
use crate::machine::AGENT_VERSION;
use crate::protocol::LimitWindow;
use crate::time::Utc;

const SHARED_LIMIT: &str = "codex";
const ARGS: [&str; 5] = ["-s", "read-only", "-a", "never", "app-server"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignIn {
    account: Option<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    #[serde(rename = "type")]
    kind: String,
    email: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    account_id: Option<String>,
    rate_limits: Bucket,
    rate_limits_by_limit_id: Option<BTreeMap<String, Bucket>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bucket {
    limit_name: Option<String>,
    plan_type: Option<String>,
    primary: Option<Window>,
    secondary: Option<Window>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    used_percent: f64,
    window_duration_mins: Option<u32>,
    resets_at: Option<i64>,
}

async fn ask(program: &mut Program, id: u8, method: &str, params: Value) -> io::Result<Value> {
    program
        .send(&json!({"id": id, "method": method, "params": params}))
        .await?;

    let mut reply = program
        .receive(|message| {
            (message.get("id")?.as_u64()? == u64::from(id) && message.get("method").is_none())
                .then(|| message.clone())
        })
        .await?;

    match reply.get_mut("result") {
        Some(result) => Ok(result.take()),
        None => Err(io::Error::other("Codex refused to report its limits")),
    }
}

fn read_windows((id, bucket): (String, Bucket)) -> impl Iterator<Item = LimitWindow> {
    let name = bucket
        .limit_name
        .or_else(|| (id != SHARED_LIMIT).then_some(id));

    [bucket.primary, bucket.secondary]
        .into_iter()
        .flatten()
        .map(move |window| LimitWindow {
            minutes: window.window_duration_mins,
            name: name.clone(),
            used_percent: window.used_percent.max(0.0),
            resets_at: window
                .resets_at
                .map(|seconds| Utc::from_millis(seconds.saturating_mul(1000))),
        })
}

fn read_reply(email: Option<String>, reply: Value) -> io::Result<Option<Reading>> {
    let limits: Limits = decode(reply)?;
    let plan = limits.rate_limits.plan_type.clone();
    let buckets = limits
        .rate_limits_by_limit_id
        .filter(|buckets| !buckets.is_empty())
        .unwrap_or_else(|| BTreeMap::from([(SHARED_LIMIT.into(), limits.rate_limits)]));
    let mut windows: Vec<LimitWindow> = buckets.into_iter().flat_map(read_windows).collect();

    windows.sort_by_key(|window| (window.name.is_some(), window.minutes));

    Ok((!windows.is_empty()).then(|| Reading {
        account: account_key(limits.account_id, email),
        plan,
        windows,
    }))
}

pub async fn read(home: &Home<'_>) -> io::Result<Option<Reading>> {
    let mut program = Program::start("codex", &ARGS, home)?;
    let client = json!({"clientInfo": {
        "name": "fleetfrog",
        "title": "FleetFrog",
        "version": AGENT_VERSION,
    }});

    ask(&mut program, 1, "initialize", client).await?;
    program.send(&json!({"method": "initialized"})).await?;

    let sign_in = ask(
        &mut program,
        2,
        "account/read",
        json!({"refreshToken": false}),
    )
    .await?;
    let SignIn { account } = decode(sign_in)?;

    let Some(account) = account.filter(|account| account.kind == "chatgpt") else {
        program.finish().await;
        return Ok(None);
    };

    let limits = ask(&mut program, 3, "account/rateLimits/read", Value::Null).await?;

    program.finish().await;
    read_reply(account.email, limits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_bucket_and_puts_the_shared_windows_first() {
        let shared = json!({
            "limitName": null,
            "planType": "pro",
            "primary": {"usedPercent": 30, "windowDurationMins": 10080, "resetsAt": 1780000000},
            "secondary": {"usedPercent": 5, "windowDurationMins": 300, "resetsAt": null},
        });
        let reading = read_reply(None, json!({
            "accountId": "example",
            "rateLimits": shared,
            "rateLimitsByLimitId": {
                "a-heron": {"limitName": "Heron", "primary": {"usedPercent": 80, "windowDurationMins": 300}},
                "b-otter": {"limitName": null, "primary": {"usedPercent": 60, "windowDurationMins": 300}},
                "codex": shared,
            },
        }))
        .unwrap()
        .unwrap();
        let windows: Vec<_> = reading
            .windows
            .iter()
            .map(|window| (window.name.as_deref(), window.minutes, window.used_percent))
            .collect();

        assert_eq!(reading.plan.as_deref(), Some("pro"));
        assert_eq!(
            windows,
            [
                (None, Some(300), 5.0),
                (None, Some(10_080), 30.0),
                (Some("Heron"), Some(300), 80.0),
                (Some("b-otter"), Some(300), 60.0),
            ]
        );
        assert_eq!(
            reading.windows[1].resets_at,
            Some(Utc::from_millis(1_780_000_000_000))
        );
    }
    #[test]
    fn only_the_same_person_in_the_same_workspace_shares_an_account() {
        let account = |workspace: &str, email: Option<&str>| {
            read_reply(
                email.map(Into::into),
                json!({"accountId": workspace, "rateLimits": {"primary": {"usedPercent": 30}}}),
            )
            .unwrap()
            .unwrap()
            .account
        };
        let robin = account("orchard", Some("robin@example.test"));

        assert!(robin.is_some());
        assert_eq!(robin, account("orchard", Some("robin@example.test")));
        assert_ne!(robin, account("orchard", Some("wren@example.test")));
        assert_ne!(robin, account("pond", Some("robin@example.test")));
        assert_eq!(account("orchard", None), None);
    }
}
