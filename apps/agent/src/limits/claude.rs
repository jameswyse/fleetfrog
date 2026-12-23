use std::io;

use serde::Deserialize;
use serde_json::{Value, json};

use super::program::{Home, Program};
use super::{Money, Reading, WEEK, account_key, decode, spending};
use crate::protocol::{LimitSpending, LimitWindow};
use crate::time::Utc;

const FIVE_HOURS: u32 = 5 * 60;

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
struct SignIn {
    stored_login_organization_uuid: Option<String>,
    account: Option<Account>,
}

#[derive(Deserialize)]
struct Account {
    email: Option<String>,
    #[serde(rename = "subscriptionType")]
    plan: Option<String>,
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
    spend: Option<Value>,
}

#[derive(Deserialize)]
struct Spend {
    enabled: bool,
    used: Amount,
    limit: Option<Amount>,
}

#[derive(Deserialize)]
struct Amount {
    amount_minor: f64,
    exponent: i32,
    currency: String,
}

impl Amount {
    fn money(&self) -> Money {
        Money {
            minor: self.amount_minor,
            exponent: self.exponent,
        }
    }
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

fn read_spend(reply: Value) -> Option<LimitSpending> {
    let Spend {
        enabled,
        used,
        limit,
    } = serde_json::from_value(reply).ok()?;

    spending(
        used.money(),
        limit.map(|limit| limit.money()),
        used.currency,
    )
    .filter(|_| enabled)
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

fn read_reply(sign_in: Value, usage: Value) -> io::Result<Option<Reading>> {
    let SignIn {
        stored_login_organization_uuid,
        account,
    } = decode(sign_in)?;
    let Usage {
        subscription_type,
        rate_limits_available,
        rate_limits,
    } = decode(usage)?;
    let Some(limits) = rate_limits else {
        return match rate_limits_available {
            Some(false) => Ok(None),
            _ => Err(io::Error::other("Claude Code could not fetch its limits")),
        };
    };
    let (email, plan) = account.map_or((None, None), |account| (account.email, account.plan));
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
        account: account_key(stored_login_organization_uuid, email),
        plan: plan.or(subscription_type),
        windows,
        credits: None,
        resets: Vec::new(),
        pay_as_you_go: limits.spend.and_then(read_spend),
    }))
}

pub async fn read(home: &Home<'_>) -> io::Result<Option<Reading>> {
    let mut program = Program::start("claude", &ARGS, home)?;
    let sign_in = ask(&mut program, "1", json!({"subtype": "initialize"})).await?;
    let usage = ask(
        &mut program,
        "2",
        json!({"subtype": "get_usage", "skip_behaviors": true}),
    )
    .await?;

    program.finish().await;
    read_reply(sign_in, usage)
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
    fn the_signed_in_account_names_the_plan_when_it_can() {
        let plan = |account: Value| {
            read_reply(
                json!({"account": account}),
                json!({
                    "subscription_type": "max",
                    "rate_limits": {"seven_day": {"utilization": 40}},
                }),
            )
            .unwrap()
            .unwrap()
            .plan
        };

        assert_eq!(
            plan(json!({"subscriptionType": "Claude Ultra"})).as_deref(),
            Some("Claude Ultra")
        );
        assert_eq!(plan(json!({})).as_deref(), Some("max"));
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
    fn usage_credits_that_are_on_report_what_they_have_spent() {
        let spent = |spend: Value| {
            read_reply(
                json!({}),
                json!({"rate_limits": {"seven_day": {"utilization": 40}, "spend": spend}}),
            )
            .unwrap()
            .unwrap()
            .pay_as_you_go
        };
        let money = |minor: u32| json!({"amount_minor": minor, "currency": "AUD", "exponent": 2});

        assert_eq!(
            spent(json!({"enabled": true, "used": money(1250), "limit": money(5000)})),
            Some(LimitSpending {
                used: 12.5,
                limit: Some(50.0),
                currency: "AUD".into(),
            })
        );

        for hidden in [
            json!({"enabled": false, "used": money(1250), "limit": money(5000)}),
            json!({"enabled": true, "used": 1250}),
            Value::Null,
        ] {
            assert_eq!(spent(hidden), None);
        }
    }

    #[test]
    fn a_reply_that_does_not_rule_limits_out_is_a_failed_read() {
        for usage in [
            json!({"rate_limits_available": true, "rate_limits": null}),
            json!({}),
        ] {
            assert!(read_reply(json!({}), usage).is_err());
        }
    }

    #[test]
    fn only_the_same_person_in_the_same_organization_shares_an_account() {
        let account = |organization: &str, email: Option<&str>| {
            read_reply(
                json!({"stored_login_organization_uuid": organization, "account": {"email": email}}),
                json!({"rate_limits": {"five_hour": {"utilization": 40}}}),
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
