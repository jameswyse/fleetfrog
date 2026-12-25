use std::io;
use std::path::PathBuf;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::program::{Home, Program};
use super::{Reading, WEEK, account_key, decode, spending};
use crate::paths;
use crate::protocol::{LimitSpending, LimitWindow};
use crate::time::Utc;

pub const HOME_VARIABLE: &str = "GROK_HOME";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignIn {
    is_authenticated: bool,
    user_info: Option<User>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct User {
    user_id: u64,
    email: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    status: String,
    plan: Option<String>,
    period: Option<String>,
    used_percent: Option<f64>,
    resets_at: Option<Utc>,
    pay_as_you_go: Option<Value>,
    partial_failure: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spend {
    used_cents: f64,
    limit_cents: Option<f64>,
}

pub fn home() -> PathBuf {
    std::env::var_os(HOME_VARIABLE)
        .filter(|path| !path.is_empty())
        .map_or_else(|| PathBuf::from(paths::home()).join(".grok"), PathBuf::from)
}

fn read_spend(reply: Value) -> Option<LimitSpending> {
    let Spend {
        used_cents,
        limit_cents,
    } = serde_json::from_value(reply).ok()?;

    spending(used_cents, limit_cents, 2, "USD".into())
}

fn read_reply(user: User, usage: Usage) -> io::Result<Option<Reading>> {
    let unavailable = || Err(io::Error::other("Grok could not fetch its limits"));

    match usage.status.as_str() {
        "ok" => {}
        "managedByTeam" | "apiKey" | "modelEndpoint" | "selfMetered" => return Ok(None),
        _ => return unavailable(),
    }

    let Some(used_percent) = usage.used_percent else {
        return match usage.partial_failure {
            Some(_) => unavailable(),
            None => Ok(None),
        };
    };
    let (minutes, name) = match usage.period.as_deref() {
        Some("weekly") => (Some(WEEK), None),
        Some("monthly") => (None, Some("Month".into())),
        _ => (None, None),
    };

    Ok(Some(Reading {
        account: account_key(Some(user.user_id.to_string()), user.email),
        plan: usage.plan,
        windows: vec![LimitWindow {
            minutes,
            name,
            used_percent: used_percent.max(0.0),
            resets_at: usage.resets_at,
        }],
        credits: None,
        resets: Vec::new(),
        pay_as_you_go: usage.pay_as_you_go.and_then(read_spend),
        checked_at: None,
    }))
}

async fn ask<T: DeserializeOwned>(home: &Home<'_>, args: &[&str]) -> io::Result<T> {
    let reply = Program::start("grok", args, home)?.output().await?;

    if reply.trim().is_empty() {
        return Err(io::Error::other("Grok did not report its limits"));
    }

    decode(serde_json::from_str(&reply).unwrap_or_default())
}

pub async fn read(home: &Home<'_>) -> io::Result<Option<Reading>> {
    let sign_in: SignIn = ask(home, &["whoami", "--format", "json"]).await?;

    if !sign_in.is_authenticated {
        return Ok(None);
    }

    let user = sign_in
        .user_info
        .ok_or_else(|| io::Error::other("Grok did not say who is signed in"))?;

    read_reply(user, ask(home, &["usage", "--json"]).await?)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn reply(usage: Value) -> io::Result<Option<Reading>> {
        let robin = User {
            user_id: 7,
            email: Some("robin@example.test".into()),
        };

        read_reply(robin, decode(usage).unwrap())
    }

    #[test]
    fn reads_the_plan_its_limit_and_what_it_has_spent() {
        let reading = reply(json!({
            "status": "ok",
            "plan": "Heron",
            "period": "weekly",
            "usedPercent": 12.5,
            "resetsAt": "2026-06-04T10:00:00Z",
            "payAsYouGo": {"mode": "limited", "usedCents": 1250, "limitCents": 5000},
            "partialFailure": null,
        }))
        .unwrap()
        .unwrap();

        assert_eq!(reading.plan.as_deref(), Some("Heron"));
        assert_eq!(
            reading.windows,
            [LimitWindow {
                minutes: Some(10_080),
                name: None,
                used_percent: 12.5,
                resets_at: Utc::parse("2026-06-04T10:00:00Z"),
            }]
        );
        assert_eq!(
            reading.pay_as_you_go,
            Some(LimitSpending {
                used: 12.5,
                limit: Some(50.0),
                currency: "USD".into(),
            })
        );
    }

    #[test]
    fn a_monthly_limit_without_a_spending_limit_is_read_too() {
        let reading = reply(json!({
            "status": "ok",
            "period": "monthly",
            "usedPercent": 3,
            "payAsYouGo": {"mode": "unlimited", "usedCents": 0},
        }))
        .unwrap()
        .unwrap();

        assert_eq!(reading.windows[0].name.as_deref(), Some("Month"));
        assert_eq!(
            reading.pay_as_you_go,
            Some(LimitSpending {
                used: 0.0,
                limit: None,
                currency: "USD".into(),
            })
        );
    }

    #[test]
    fn an_account_grok_reports_no_limit_for_has_no_reading() {
        for usage in [
            json!({"status": "managedByTeam"}),
            json!({"status": "apiKey"}),
            json!({"status": "ok", "plan": "Heron", "partialFailure": null}),
        ] {
            assert!(reply(usage).unwrap().is_none());
        }
    }

    #[test]
    fn a_limit_grok_could_not_fetch_is_a_failed_read() {
        for usage in [
            json!({"status": "ok", "partialFailure": "planUsage"}),
            json!({"status": "heron"}),
        ] {
            assert!(reply(usage).is_err());
        }
    }
}
