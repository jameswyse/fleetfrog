use super::super::page::{Cell, Page, cell, column};
use super::super::terminal::Tone;
use super::super::values::{bar, counted, dollars};
use super::{agent_name, read, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

const BAR: usize = 16;
const LOW: f64 = 80.0;
const OLD_SECONDS: u64 = 3600;
const PAST_RESETS: usize = 5;
const HOUR_MILLIS: i64 = 60 * 60 * 1000;
const DAY_MILLIS: i64 = 24 * HOUR_MILLIS;

pub fn refresh(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["requested"].as_bool()?.then_some(())?;
    page.title("Plan limit refresh requested.");
    page.hint("Check the latest readings with", "fleetfrog limits");
    Some(())
}

#[derive(Deserialize)]
struct Limits {
    accounts: Vec<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    tool: String,
    plan: Option<String>,
    #[serde(default)]
    windows: Vec<Window>,
    credits: Option<Credits>,
    pay_as_you_go: Option<Spending>,
    #[serde(default)]
    resets: Vec<Reset>,
    #[serde(default)]
    past_resets: Vec<PastReset>,
    read_at: Option<Utc>,
    age_seconds: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    name: Option<String>,
    used_percent: f64,
    resets_at: Option<Utc>,
    runs_out_at: Option<Utc>,
}

#[derive(Deserialize)]
struct Credits {
    balance: Option<f64>,
    unlimited: bool,
}

#[derive(Deserialize)]
struct Spending {
    used: f64,
    limit: Option<f64>,
    currency: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reset {
    count: u64,
    expires_at: Option<Utc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PastReset {
    kind: String,
    due_at: Option<Utc>,
    last_read_at: Utc,
    noticed_at: Utc,
    limits: Vec<UsedLimit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsedLimit {
    name: String,
    used_percent: f64,
}

fn how_early(reset: &PastReset) -> String {
    let noticed = reset.noticed_at.millis();
    let early = reset.due_at.map_or(0, |due| due.millis() - noticed);
    let doubt = noticed - reset.last_read_at.millis();
    if early < HOUR_MILLIS || doubt > early / 10 {
        return "early".into();
    }
    let (size, one, many) = if early < DAY_MILLIS {
        (HOUR_MILLIS, "hour", "hours")
    } else {
        (DAY_MILLIS, "day", "days")
    };
    let amount = (early + size / 2) / size;
    format!("{} early", counted(amount as u64, one, many))
}

fn past_reset(page: &Page, name: &str, reset: &PastReset) -> Vec<Cell> {
    let (from, to) = (reset.last_read_at.millis(), reset.noticed_at.millis());
    let due = reset
        .due_at
        .filter(|due| reset.kind == "scheduled" && (from..=to).contains(&due.millis()));
    let first = page.screen.date(due.unwrap_or(reset.last_read_at));
    let last = page.screen.date(due.unwrap_or(reset.noticed_at));
    let day = if first == last {
        first
    } else {
        format!("{first} to {last}")
    };
    let timing = match reset.kind.as_str() {
        "early" => how_early(reset),
        "saved" => "saved reset used".into(),
        _ => String::new(),
    };
    let used: Vec<String> = reset
        .limits
        .iter()
        .map(|limit| format!("{} {:.0}%", limit.name, limit.used_percent))
        .collect();

    vec![
        cell(name),
        cell(day),
        cell(format!("{} used", used.join(" · "))).quiet(),
        cell(timing),
    ]
}

fn account_names(accounts: &[Account]) -> Vec<String> {
    accounts
        .iter()
        .enumerate()
        .map(|(index, Account { tool, .. })| {
            let count = |accounts: &[Account]| accounts.iter().filter(|a| a.tool == *tool).count();
            if count(accounts) == 1 {
                agent_name(tool).into()
            } else {
                format!("{} {}", agent_name(tool), count(&accounts[..=index]))
            }
        })
        .collect()
}

fn money(amount: f64, currency: &str) -> String {
    let amount = dollars(amount);
    if currency == "USD" {
        amount
    } else {
        format!("{} {currency}", amount.replace('$', ""))
    }
}

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Limits { accounts } = read(answer)?;
    if accounts.is_empty() {
        page.title("No limits to show.");
        page.note("FleetFrog reads them from the coding agents signed in on your machines.");
        page.hint("Check a machine with", "fleetfrog machines show <machine>");
        return Some(());
    }
    let names = account_names(&accounts);
    for (account, name) in accounts.iter().zip(&names) {
        page.gap();
        let read_at = when(page, account.read_at);
        let old = account.age_seconds.is_some_and(|age| age > OLD_SECONDS);
        page.line(
            0,
            &[
                cell(name).tone(Tone::Accent),
                cell(account.plan.as_deref().unwrap_or_default()),
                cell(if old {
                    format!("last read {read_at}")
                } else {
                    String::new()
                })
                .tone(Tone::Warning),
            ],
        );
        let rows: Vec<Vec<Cell>> = account
            .windows
            .iter()
            .map(|window| {
                let tone = if window.used_percent >= 100.0 {
                    Tone::Bad
                } else if window.runs_out_at.is_some() || window.used_percent >= LOW {
                    Tone::Warning
                } else {
                    Tone::Plain
                };
                let resets = window
                    .resets_at
                    .map(|at| format!("resets {}", page.screen.when(at)))
                    .unwrap_or_default();
                let runs_out = if window.used_percent >= 100.0 {
                    "used up".into()
                } else {
                    window
                        .runs_out_at
                        .map(|at| format!("runs out {}", page.screen.when(at)))
                        .unwrap_or_default()
                };
                vec![
                    cell(window.name.as_deref().unwrap_or("Limit")),
                    cell(bar(window.used_percent / 100.0, BAR)).tone(tone),
                    cell(format!("{:.0}% used", window.used_percent)).tone(tone),
                    cell(resets),
                    cell(runs_out).tone(tone),
                ]
            })
            .collect();
        page.table(
            2,
            &[
                column("").shrinks_to(12),
                column("").optional(),
                column("").right(),
                column(""),
                column("").shrinks_to(16),
            ],
            &rows,
        );
        let credits = account.credits.as_ref().and_then(|credits| {
            if credits.unlimited {
                Some("unlimited credits".into())
            } else {
                credits
                    .balance
                    .filter(|balance| *balance > 0.0)
                    .map(|balance| format!("{balance:.0} credits left"))
            }
        });
        let paid = account.pay_as_you_go.as_ref().map(|spending| {
            let used = money(spending.used, &spending.currency);
            match spending.limit {
                Some(limit) => format!(
                    "pay as you go: {used} of {}",
                    money(limit, &spending.currency)
                ),
                None => format!("pay as you go: {used}"),
            }
        });
        let resets: u64 = account.resets.iter().map(|reset| reset.count).sum();
        let resets = (resets > 0).then(|| {
            let soonest = account.resets.iter().filter_map(|r| r.expires_at).min();
            let expiry = soonest
                .map(|at| format!(", first expires {}", page.screen.when(at)))
                .unwrap_or_default();
            format!("{} to use{expiry}", counted(resets, "reset", "resets"))
        });
        for fact in [credits, paid, resets].into_iter().flatten() {
            page.line(2, &[cell(fact).quiet()]);
        }
    }
    let mut past: Vec<_> = accounts
        .iter()
        .zip(&names)
        .flat_map(|(account, name)| account.past_resets.iter().map(move |reset| (name, reset)))
        .collect();
    past.sort_by_key(|(_, reset)| std::cmp::Reverse(reset.noticed_at.millis()));
    if past.is_empty() {
        return Some(());
    }
    page.heading("Recent resets");
    let rows: Vec<_> = past
        .iter()
        .take(PAST_RESETS)
        .map(|(name, reset)| past_reset(page, name, reset))
        .collect();
    page.table(
        2,
        &[
            column(""),
            column(""),
            column("").shrinks_to(12),
            column(""),
        ],
        &rows,
    );
    if past.len() > PAST_RESETS {
        page.note("Add --json for older resets.");
    }
    Some(())
}
