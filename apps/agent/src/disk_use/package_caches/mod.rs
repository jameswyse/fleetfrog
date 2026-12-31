mod folders;
mod metadata;
mod programs;
mod projects;

use std::path::PathBuf;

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
    Measured { caches: Vec<Cache> },
    Cleaned,
    Skipped { message: String },
    Failed { message: String },
}

fn skipped(message: &str) -> Outcome {
    Outcome::Skipped {
        message: message.into(),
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
    let result = tokio::time::timeout(super::TIME_LIMIT / 2, receiver).await;
    scan.cancel();
    result.ok()?.ok()?
}

pub async fn scan(scanner: &Scanner, stop: &Cancel) -> Outcome {
    measure_both(refusal, |tool| async move {
        let program = programs::resolve(tool, stop).await?;
        let mut cache = in_background(stop, move |stop| folders::measure(&program, stop)).await?;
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
        if let Some(cache) = inspect(tool).await {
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
    if !programs::idle(tool, &programs::processes().await) {
        return skipped(BUSY);
    }
    let Some(program) = programs::resolve(tool, stop).await else {
        return skipped(CHANGED);
    };
    if let Some(message) = program.blocked() {
        return Outcome::Skipped { message };
    }
    if !folders::ready(&program, stamp, stop) {
        return skipped(CHANGED);
    }
    if tool == Tool::Pnpm
        && let Some(message) = projects::blocked(&program.root, scanner, stop).await
    {
        return Outcome::Skipped { message };
    }
    match in_background(stop, move |stop| {
        Some(folders::check_contents(&program, stop))
    })
    .await
    {
        Some(Ok(())) => {}
        Some(Err(message)) => return Outcome::Skipped { message },
        None => return skipped(CHANGED),
    }
    let Some(program) = programs::resolve(tool, stop).await else {
        return skipped(CHANGED);
    };
    let processes = programs::processes().await;
    run_if_ready(program, stamp, stop, &processes, refusal).await
}

async fn run_if_ready(
    program: programs::Program,
    stamp: &str,
    stop: &Cancel,
    processes: &str,
    refusal: impl FnOnce() -> Option<Outcome>,
) -> Outcome {
    let tool = program.tool;
    if !programs::idle(tool, processes) {
        return skipped(BUSY);
    }
    if !folders::ready(&program, stamp, stop) {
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
        Ok(output) if output.status.success() => Outcome::Cleaned,
        _ => Outcome::Failed {
            message: "Cleanup may have removed some files. Scan again to check the cache.".into(),
        },
    }
}

#[cfg(test)]
mod tests;
