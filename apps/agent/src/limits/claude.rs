use std::io;

use serde::Deserialize;
use serde_json::{Value, json};

use super::program::{Home, Program};
use super::{Reading, account_key, decode};
use crate::protocol::LimitWindow;
use crate::time::Utc;

const FIVE_HOURS: u32 = 5 * 60;
const WEEK: u32 = 7 * 24 * 60;

const ARGS: [&str; 10] = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--settings",
    r#"{"disableAllHooks":true}"#,
];

#[derive(Deserialize)]
struct Account {
    stored_login_organization_uuid: Option<String>,
}

#[derive(Deserialize)]
struct Usage {
    subscription_type: Option<String>,
    rate_limits_available: Option<bool>,
    rate_limits: Option<Limits>,
}

#[derive(Deserialize)]
struct Limits {
    five_hour: Option<Window>,
    seven_day: Option<Window>,
    model_scoped: Option<Vec<ModelWindow>>,
}

#[derive(Deserialize)]
struct Window {
    utilization: Option<f64>,
    resets_at: Option<Utc>,
}

#[derive(Deserialize)]
struct ModelWindow {
    display_name: Option<String>,
    #[serde(flatten)]
    window: Window,
}

fn window(minutes: u32, name: Option<String>, window: Window) -> Option<LimitWindow> {
    Some(LimitWindow {
        minutes: Some(minutes),
        name,
        used_percent: window.utilization?.max(0.0),
        resets_at: window.resets_at,
    })
}

async fn ask(program: &mut Program, id: &str, request: Value) -> io::Result<Value> {
    program
        .send(&json!({"type": "control_request", "request_id": id, "request": request}))
        .await?;

    let reply = program
        .receive(|message| {
            let reply = message.get("response")?;

            (reply.get("request_id")?.as_str()? == id).then(|| reply.clone())
        })
        .await?;

    match reply.get("subtype").and_then(Value::as_str) {
        Some("success") => Ok(reply["response"].clone()),
        _ => Err(io::Error::other("Claude Code refused to report its limits")),
    }
}

fn read_reply(account: Value, usage: Value) -> io::Result<Option<Reading>> {
    let account: Account = decode(account)?;
    let Usage {
        subscription_type,
        rate_limits_available,
        rate_limits,
    } = decode(usage)?;
    let Some(limits) = rate_limits else {
        return match rate_limits_available {
            Some(true) => Err(io::Error::other("Claude Code could not fetch its limits")),
            _ => Ok(None),
        };
    };
    let windows: Vec<LimitWindow> = [(FIVE_HOURS, limits.five_hour), (WEEK, limits.seven_day)]
        .into_iter()
        .filter_map(|(minutes, found)| window(minutes, None, found?))
        .chain(
            limits
                .model_scoped
                .into_iter()
                .flatten()
                .filter_map(|model| window(WEEK, Some(model.display_name?), model.window)),
        )
        .collect();

    Ok((!windows.is_empty()).then(|| Reading {
        account: account
            .stored_login_organization_uuid
            .as_deref()
            .map(account_key),
        plan: subscription_type,
        windows,
    }))
}

pub async fn read(home: &Home<'_>) -> io::Result<Option<Reading>> {
    let mut program = Program::start("claude", &ARGS, home)?;
    let account = ask(&mut program, "1", json!({"subtype": "initialize"})).await?;
    let usage = ask(
        &mut program,
        "2",
        json!({"subtype": "get_usage", "skip_behaviors": true}),
    )
    .await?;

    program.finish().await;
    read_reply(account, usage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_window_an_account_has() {
        let reading = read_reply(
            json!({"stored_login_organization_uuid": "example"}),
            json!({
                "subscription_type": "max",
                "rate_limits": {
                    "five_hour": null,
                    "seven_day": {"utilization": 40, "resets_at": "2026-06-04T10:00:00.123456+10:00"},
                    "seven_day_opus": null,
                    "model_scoped": [
                        {"utilization": 90, "resets_at": null},
                        {"display_name": "Heron", "utilization": 12.5, "resets_at": null},
                    ],
                },
            }),
        )
        .unwrap()
        .unwrap();

        assert_eq!(reading.plan.as_deref(), Some("max"));
        assert_eq!(
            reading.windows,
            [
                LimitWindow {
                    minutes: Some(10_080),
                    name: None,
                    used_percent: 40.0,
                    resets_at: Utc::parse("2026-06-04T00:00:00.123Z"),
                },
                LimitWindow {
                    minutes: Some(10_080),
                    name: Some("Heron".into()),
                    used_percent: 12.5,
                    resets_at: None,
                },
            ]
        );
    }

    #[test]
    fn an_account_without_plan_limits_has_no_reading() {
        for usage in [
            json!({"subscription_type": null, "rate_limits_available": false, "rate_limits": null}),
            json!({"rate_limits": {"five_hour": null, "seven_day": null}}),
        ] {
            assert!(read_reply(json!({}), usage).unwrap().is_none());
        }
    }

    #[test]
    fn limits_that_could_not_be_fetched_are_a_failed_read() {
        let usage = json!({"rate_limits_available": true, "rate_limits": null});

        assert!(read_reply(json!({}), usage).is_err());
    }
}
