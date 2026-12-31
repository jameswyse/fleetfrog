mod folders;
mod metadata;
mod programs;
mod projects;

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::audit::{self, AuditEntry};
use crate::cancel::Cancel;
use crate::installed_programs::{self, Patience};
use crate::policy::{AgentPolicy, load_policy};
use crate::protocol::Tier;
use crate::scanner::Scanner;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Pnpm,
    Go,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cache {
    tool: Tool,
    version: String,
    path: PathBuf,
    other_paths: Vec<PathBuf>,
    bytes: u64,
    stamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "_tag")]
pub enum Outcome {
    Measured {
        caches: Vec<Cache>,
    },
    Cleaned {
        #[serde(rename = "nowBytes", skip_serializing_if = "Option::is_none")]
        now_bytes: Option<u64>,
    },
    Skipped {
        message: String,
        #[serde(rename = "nowBytes", skip_serializing_if = "Option::is_none")]
        now_bytes: Option<u64>,
    },
    Failed {
        message: String,
    },
}

pub(crate) fn skipped(message: &str) -> Outcome {
    Outcome::Skipped {
        message: message.into(),
        now_bytes: None,
    }
}

fn missing_permission(policy: &AgentPolicy) -> Option<Tier> {
    [Tier::Repositories, Tier::Cleanup]
        .into_iter()
        .find(|tier| !policy.allows(*tier))
}

fn refusal() -> Option<Outcome> {
    let Ok(policy) = load_policy() else {
        return Some(skipped(
            "Check that the agent can read its permissions, then scan again.",
        ));
    };
    missing_permission(&policy).map(|tier| {
        skipped(&format!(
            "Turn on “{}” to clean package caches on this machine.",
            tier.name()
        ))
    })
}

const CHANGED: &str = "The cache changed. Scan the machine again.";
const BUSY: &str = "Finish installs and builds on this machine, then scan again.";

async fn in_background<T: Send + 'static>(
    stop: &Cancel,
    limit: Duration,
    work: impl FnOnce(&Cancel) -> Option<T> + Send + 'static,
) -> Option<T> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let scan = stop.child();
    let stop = scan.clone();
    std::thread::Builder::new()
        .spawn(move || {
            super::priority::run_in_background();
            let _ = sender.send(work(&stop));
        })
        .ok()?;
    let result = tokio::time::timeout(limit, receiver).await;
    scan.cancel();
    result.ok()?.ok()?
}

pub async fn scan(scanner: &Scanner, stop: &Cancel) -> Outcome {
    measure_both(refusal, |tool| async move {
        let program = programs::resolve(tool, stop).await?;
        let mut cache = in_background(stop, super::TIME_LIMIT / 2, move |stop| {
            folders::measure(&program, stop)
        })
        .await?;
        if tool == Tool::Pnpm && cache.blocked.is_none() && refusal().is_none() {
            cache.blocked = projects::blocked(&cache.path, scanner, stop).await;
        }
        Some(cache)
    })
    .await
}

async fn measure_both<F: Future<Output = Option<Cache>>>(
    refusal: impl Fn() -> Option<Outcome>,
    inspect: impl Fn(Tool) -> F,
) -> Outcome {
    if let Some(reason) = refusal() {
        return reason;
    }
    let mut caches = Vec::new();
    for tool in [Tool::Pnpm, Tool::Go] {
        if let Some(cache) = inspect(tool).await
            && cache.bytes > 0
        {
            caches.push(cache);
        }
        if let Some(reason) = refusal() {
            return reason;
        }
    }
    Outcome::Measured { caches }
}

pub async fn clean(scanner: &Scanner, tool: Tool, stamp: &str, stop: &Cancel) -> Outcome {
    let result = exclusive(clean_reviewed(scanner, tool, stamp, stop)).await;
    if matches!(result, Outcome::Skipped { .. }) {
        return refusal().unwrap_or(result);
    }
    result
}

async fn exclusive(cleanup: impl Future<Output = Outcome>) -> Outcome {
    static CLEANING: Mutex<()> = Mutex::const_new(());
    let Ok(_guard) = CLEANING.try_lock() else {
        return skipped("Another cache cleanup is running. Scan again when it finishes.");
    };
    cleanup.await
}

async fn clean_reviewed(scanner: &Scanner, tool: Tool, stamp: &str, stop: &Cancel) -> Outcome {
    if let Some(reason) = refusal() {
        return reason;
    }
    let Some(program) = programs::resolve(tool, stop).await else {
        return skipped(CHANGED);
    };
    let outcome = attempt(scanner, program.clone(), stamp, stop).await;
    with_current_size(outcome, program, stamp, stop, refusal).await
}

async fn with_current_size(
    mut outcome: Outcome,
    program: programs::Program,
    stamp: &str,
    stop: &Cancel,
    refusal: impl Fn() -> Option<Outcome>,
) -> Outcome {
    let (Outcome::Cleaned { now_bytes } | Outcome::Skipped { now_bytes, .. }) = &mut outcome else {
        return outcome;
    };
    if refusal().is_none() {
        let measured = in_background(stop, Duration::from_secs(10), move |stop| {
            folders::measure(&program, stop)
        })
        .await;
        if refusal().is_none() {
            *now_bytes = measured
                .filter(|cache| cache.stamp == stamp)
                .map(|cache| cache.bytes);
        }
    }
    outcome
}

async fn attempt(
    scanner: &Scanner,
    program: programs::Program,
    stamp: &str,
    stop: &Cancel,
) -> Outcome {
    let tool = program.tool;
    if !programs::idle(tool, &programs::processes().await) {
        return skipped(BUSY);
    }
    if let Some(message) = program.blocked() {
        return skipped(&message);
    }
    if !folders::ready(&program, stamp, stop) {
        return skipped(CHANGED);
    }
    if tool == Tool::Pnpm
        && let Some(message) = projects::blocked(&program.root, scanner, stop).await
    {
        return skipped(&message);
    }
    let checked = match in_background(stop, super::TIME_LIMIT / 2, move |stop| {
        Some(folders::check_contents(&program, stop))
    })
    .await
    {
        Some(Ok(checked)) => checked,
        Some(Err(message)) => return skipped(&message),
        None => return skipped(CHANGED),
    };
    let Some(program) = programs::resolve(tool, stop).await else {
        return skipped(CHANGED);
    };
    let processes = programs::processes().await;
    run_if_ready(program, checked, stamp, stop, &processes, refusal).await
}

async fn run_if_ready(
    program: programs::Program,
    checked: folders::Checked,
    stamp: &str,
    stop: &Cancel,
    processes: &str,
    refusal: impl FnOnce() -> Option<Outcome>,
) -> Outcome {
    let tool = program.tool;
    if !programs::idle(tool, processes) {
        return skipped(BUSY);
    }
    if in_background(stop, Duration::from_secs(10), move |stop| {
        Some(checked.unchanged(stop))
    })
    .await
        != Some(true)
        || !folders::ready(&program, stamp, stop)
    {
        return skipped(CHANGED);
    }
    if let Some(reason) = refusal() {
        return reason;
    }
    audit::write(AuditEntry::PackageCacheCleanup {
        tool,
        path: program.root.clone(),
    });
    let patience = Patience {
        answer: super::TIME_LIMIT / 2,
        ..installed_programs::PATIENCE
    };
    match installed_programs::run(&mut program.cleanup(), patience, &Cancel::new()).await {
        Ok(output) if output.status.success() => Outcome::Cleaned { now_bytes: None },
        _ => Outcome::Failed {
            message: "Cleanup may have removed some files. Scan again to check the cache.".into(),
        },
    }
}

#[cfg(test)]
mod tests;
