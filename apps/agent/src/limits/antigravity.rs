use std::io;

use serde::Deserialize;
use serde_json::Value;

use super::{Reading, account_key, decode};
use crate::history::sources::ToolHome;
use crate::installed_programs::find_installed;
use crate::process::Cancel;
use crate::protocol::{HistoryTool, LimitWindow};
use crate::t3_code;
use crate::time::Utc;

const DRIVER: &str = "antigravity";
const FAMILY_WITHOUT_A_LABEL: &str = "Gemini";

#[derive(Deserialize)]
struct Report {
    accounts: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    source_label: Option<String>,
    email: Option<String>,
    limits: Limits,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    checked_at: Utc,
    windows: Vec<Window>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    kind: String,
    label: String,
    used_percent: f64,
    resets_at: Option<Utc>,
    window_duration_mins: Option<u32>,
}

fn model_family(label: &str, period: &str) -> String {
    let family = label
        .len()
        .checked_sub(period.len())
        .and_then(|start| label.split_at_checked(start))
        .filter(|(_, ending)| ending.eq_ignore_ascii_case(period))
        .map_or(label, |(family, _)| family.trim_end());

    match family {
        "" => FAMILY_WITHOUT_A_LABEL.into(),
        named => named.into(),
    }
}

fn read_window(window: Window) -> LimitWindow {
    LimitWindow {
        minutes: window.window_duration_mins,
        name: Some(match window.window_duration_mins {
            Some(_) => model_family(&window.label, &window.kind),
            None => window.label,
        }),
        used_percent: window.used_percent.max(0.0),
        resets_at: window.resets_at,
    }
}

fn read_reply(reply: Value) -> io::Result<Option<Reading>> {
    let accounts = decode::<Report>(reply)?
        .accounts
        .into_iter()
        .filter(|account| account["driver"] == DRIVER)
        .map(decode::<Account>)
        .collect::<io::Result<Vec<_>>>()?;

    Ok(accounts
        .into_iter()
        .find(|account| account.source_label.is_none() && !account.limits.windows.is_empty())
        .map(|Account { email, limits, .. }| Reading {
            account: account_key(
                Some(DRIVER.into()),
                email.map(|email| email.trim().to_lowercase()),
            ),
            plan: None,
            windows: limits.windows.into_iter().map(read_window).collect(),
            credits: None,
            resets: Vec::new(),
            pay_as_you_go: None,
            checked_at: Some(limits.checked_at),
        }))
}

pub fn home() -> Option<ToolHome> {
    ["t3", "agy"]
        .into_iter()
        .all(|program| find_installed(program).is_some())
        .then(|| ToolHome::usual(HistoryTool::Antigravity))
}

pub async fn read(stop: &Cancel) -> io::Result<Option<Reading>> {
    let reply = t3_code::read_limits(stop).await?;

    read_reply(serde_json::from_slice(&reply).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn account(driver: &str, fields: Value) -> Value {
        let mut account = json!({
            "id": "pond:heron",
            "driver": driver,
            "displayName": null,
            "email": "Robin@example.test",
            "plan": "Google account",
            "sourceLabel": null,
            "limits": {"checkedAt": "2026-06-01T08:00:00.000Z", "windows": [
                {"id": "a", "kind": "session", "label": "Session", "usedPercent": 12.5,
                 "resetsAt": "2026-06-01T10:00:00.000Z", "windowDurationMins": 300,
                 "remainingPercent": 88},
            ]},
        });

        account
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        account
    }

    fn reply(accounts: &[Value]) -> io::Result<Option<Reading>> {
        read_reply(json!({"readAt": "2026-06-01T09:00:00.000Z", "accounts": accounts}))
    }

    #[test]
    fn keeps_when_t3_code_checked_and_says_which_models_each_limit_covers() {
        let reading = reply(&[account(
            DRIVER,
            json!({"limits": {"checkedAt": "2026-06-01T08:00:00.000Z", "windows": [
                {"id": "a", "kind": "session", "label": "Session", "usedPercent": 12.5,
                 "resetsAt": "2026-06-01T10:00:00.000Z", "windowDurationMins": 300},
                {"id": "b", "kind": "weekly", "label": "Weekly", "usedPercent": 3,
                 "windowDurationMins": 10_080},
                {"id": "c", "kind": "weekly", "label": "Claude and GPT weekly", "usedPercent": 0,
                 "windowDurationMins": 10_080},
                {"id": "d", "kind": "other", "label": "Heron quota", "usedPercent": 100},
            ]}}),
        )])
        .unwrap()
        .unwrap();
        let windows: Vec<_> = reading
            .windows
            .iter()
            .map(|window| (window.minutes, window.name.as_deref().unwrap()))
            .collect();

        assert_eq!(
            windows,
            [
                (Some(300), "Gemini"),
                (Some(10_080), "Gemini"),
                (Some(10_080), "Claude and GPT"),
                (None, "Heron quota"),
            ]
        );
        assert_eq!(reading.windows[0].used_percent, 12.5);
        assert_eq!(
            reading.windows[0].resets_at,
            Utc::parse("2026-06-01T10:00:00Z")
        );
        assert_eq!(reading.windows[1].resets_at, None);
        assert_eq!(reading.checked_at, Utc::parse("2026-06-01T08:00:00Z"));
        assert_eq!(reading.plan, None);
    }

    #[test]
    fn leaves_other_agents_and_accounts_from_a_shared_source_alone() {
        let shared = account(DRIVER, json!({"sourceLabel": "Pond proxy"}));
        let unread = json!({"driver": "codex", "limits": "changed"});

        assert!(reply(&[]).unwrap().is_none());
        assert!(reply(&[unread, shared]).unwrap().is_none());
    }

    #[test]
    fn one_google_account_matches_on_every_computer() {
        let key = |fields| reply(&[account(DRIVER, fields)]).unwrap().unwrap().account;
        let robin = key(json!({}));

        assert_eq!(robin.as_ref().unwrap().len(), 64);
        assert_eq!(
            robin,
            key(json!({"id": "marsh:heron", "email": "robin@example.test"}))
        );
        assert_ne!(robin, key(json!({"email": "wren@example.test"})));
        assert_eq!(key(json!({"email": null})), None);
    }

    #[test]
    fn a_reply_it_cannot_read_is_a_failed_read() {
        assert!(read_reply(Value::Null).is_err());
        assert!(reply(&[account(DRIVER, json!({"limits": {"windows": []}}))]).is_err());
    }
}
