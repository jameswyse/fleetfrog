mod antigravity;
mod claude;
mod codex;
mod grok;
mod program;

use std::collections::{BTreeSet, HashSet};
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::{Notify, watch};

use crate::history::sources::{ToolHome, homes_used_since};
use crate::history::{in_background, permitted_tools};
use crate::hub::rpc::HubClient;
use crate::log;
use crate::process::Cancel;
use crate::protocol::{
    AgentRequest, HistoryTool, HomeLimits, LimitCredits, LimitReset, LimitSpending, LimitWindow,
    LimitsTurn,
};
use crate::sha256_hex;
use crate::time::Utc;
use program::Home;

const WEEK: u32 = 7 * 24 * 60;
const READ_DEADLINE: Duration = Duration::from_secs(30);
const REPORT_RETRY_DELAY: Duration = Duration::from_secs(10 * 60);
const HOME_USED_WITHIN_MILLIS: i64 = 7 * 24 * 60 * 60 * 1000;

pub struct Reading {
    account: Option<String>,
    plan: Option<String>,
    windows: Vec<LimitWindow>,
    credits: Option<LimitCredits>,
    resets: Option<Vec<LimitReset>>,
    pay_as_you_go: Option<LimitSpending>,
    checked_at: Option<Utc>,
}

#[derive(Clone, Default)]
pub struct FailingHomes(Arc<Mutex<HashSet<ToolHome>>>);

fn spending(
    used: f64,
    limit: Option<f64>,
    exponent: i32,
    currency: String,
) -> Option<LimitSpending> {
    let major = |minor: f64| {
        let amount = minor / 10_f64.powi(exponent);

        (amount.is_finite() && amount >= 0.0).then_some(amount)
    };
    let known_currency =
        currency.len() == 3 && currency.bytes().all(|letter| letter.is_ascii_uppercase());

    Some(LimitSpending {
        used: major(used).filter(|_| known_currency)?,
        limit: limit.and_then(major),
        currency,
    })
}

fn account_key(workspace: Option<String>, email: Option<String>) -> Option<String> {
    Some(sha256_hex(format!("{}\0{}", workspace?, email?).as_bytes()))
}

fn decode<T: DeserializeOwned>(reply: Value) -> io::Result<T> {
    serde_json::from_value(reply)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "The reply had an unknown shape"))
}

async fn ask_program(home: &ToolHome) -> io::Result<Option<Reading>> {
    let path = home.path.as_path();
    let selected = |variable| Home {
        variable,
        path: (!home.is_default()).then_some(path),
    };
    let reading = async {
        match (home.tool, home.variable()) {
            (HistoryTool::ClaudeCode, Some(variable)) => claude::read(&selected(variable)).await,
            (HistoryTool::Codex, Some(variable)) => codex::read(&selected(variable)).await,
            (HistoryTool::GrokBuild, _) => {
                grok::read(&Home {
                    variable: crate::paths::GROK_HOME,
                    path: Some(path),
                })
                .await
            }
            (HistoryTool::ClaudeCode | HistoryTool::Codex, None)
            | (
                HistoryTool::Deepseek
                | HistoryTool::Pi
                | HistoryTool::Opencode
                | HistoryTool::KimiCode
                | HistoryTool::Antigravity
                | HistoryTool::Zcode,
                _,
            ) => Ok(None),
        }
    };

    tokio::time::timeout(READ_DEADLINE, reading)
        .await
        .unwrap_or_else(|_| Err(io::ErrorKind::TimedOut.into()))
}

async fn read(home: &ToolHome, stop: &Cancel) -> Option<io::Result<Option<Reading>>> {
    let result = if home.tool == HistoryTool::Antigravity {
        antigravity::read(stop).await
    } else {
        stop.unless_cancelled(ask_program(home)).await?
    };

    if stop.is_cancelled() {
        return None;
    }

    Some(match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        result => result,
    })
}

async fn check(
    home: &ToolHome,
    FailingHomes(failing): &FailingHomes,
    stop: &Cancel,
) -> Option<HomeLimits> {
    let tool = home.tool;
    let path = home.path.to_string_lossy().into_owned();
    let result = read(home, stop).await?;

    if result.is_ok() {
        failing.lock().unwrap().remove(home);
    }

    Some(match result {
        Ok(Some(Reading {
            account,
            plan,
            windows,
            credits,
            resets,
            pay_as_you_go,
            checked_at,
        })) => HomeLimits::Read {
            tool,
            home: path,
            account,
            plan,
            windows,
            credits,
            resets,
            pay_as_you_go,
            checked_at,
        },
        Ok(None) => HomeLimits::NoLimits { tool, home: path },
        Err(error) => {
            if failing.lock().unwrap().insert(home.clone()) {
                log::warning(&format!("Could not read the plan limits for {path}"), error);
            }
            HomeLimits::Failed { tool, home: path }
        }
    })
}

fn unchanged(home: &ToolHome) -> HomeLimits {
    HomeLimits::Unchanged {
        tool: home.tool,
        home: home.path.to_string_lossy().into_owned(),
    }
}

fn signed_in_home(used: ToolHome) -> ToolHome {
    match used.tool {
        HistoryTool::GrokBuild => ToolHome {
            path: crate::paths::grok_home(),
            ..used
        },
        _ => used,
    }
}

fn homes_to_read(mut tools: Vec<HistoryTool>, since: Utc) -> BTreeSet<ToolHome> {
    let antigravity = tools
        .contains(&HistoryTool::Antigravity)
        .then(antigravity::home)
        .flatten();

    tools.retain(|tool| *tool != HistoryTool::Antigravity);

    homes_used_since(&tools, since)
        .into_iter()
        .map(signed_in_home)
        .chain(antigravity)
        .collect()
}

async fn send(client: &HubClient, homes: Vec<HomeLimits>) -> Result<LimitsTurn, String> {
    let reply = client
        .call(AgentRequest::ReportLimits { homes })
        .await
        .map_err(|error| error.to_string())?;

    serde_json::from_value(reply).map_err(|error| error.to_string())
}

pub async fn report(
    client: Arc<HubClient>,
    mut configured: watch::Receiver<Vec<HistoryTool>>,
    refresh: Arc<Notify>,
    failing: FailingHomes,
    stop: Cancel,
) {
    let mut checked: Option<(ToolHome, HomeLimits)> = None;

    if !matches!(
        stop.unless_cancelled(configured.changed()).await,
        Some(Ok(()))
    ) {
        return;
    }

    loop {
        let tools = permitted_tools(&configured);
        let since = Utc::from_millis(Utc::now().millis() - HOME_USED_WITHIN_MILLIS);
        let Some(homes) = stop
            .unless_cancelled(in_background(move || homes_to_read(tools, since)))
            .await
        else {
            return;
        };

        let entries = homes
            .iter()
            .map(|home| match checked.take_if(|(found, _)| found == home) {
                Some((_, limits)) => limits,
                None => unchanged(home),
            })
            .collect();

        checked = None;

        let Some(turn) = stop.unless_cancelled(send(&client, entries)).await else {
            return;
        };
        let wait = match turn {
            Ok(LimitsTurn::Read { home }) => {
                if let Some(home) = homes.into_iter().nth(home) {
                    if permitted_tools(&configured).contains(&home.tool) {
                        let Some(limits) = check(&home, &failing, &stop).await else {
                            return;
                        };

                        checked = Some((home, limits));
                    }

                    continue;
                }

                REPORT_RETRY_DELAY
            }
            Ok(LimitsTurn::Wait { seconds }) => Duration::from_secs(seconds),
            Err(error) => {
                log::warning("Could not report plan limits", error);
                REPORT_RETRY_DELAY
            }
        };

        tokio::select! {
            biased;
            () = stop.cancelled() => return,
            () = tokio::time::sleep(wait) => {}
            () = refresh.notified() => {}
            changed = configured.changed() => if changed.is_err() { return },
        }
    }
}
