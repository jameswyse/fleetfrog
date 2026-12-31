mod folders;
mod programs;
mod projects;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::audit::{self, AuditEntry};
use crate::cancel::Cancel;
use crate::installed_programs::{self, Patience};
use crate::policy::load_policy;
use crate::protocol::Tier;
use crate::scanner::Scanner;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Pnpm,
    Go,
}

type RootIdentities = Vec<Option<(u64, u64, i64, i64)>>;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cache {
    #[serde(skip)]
    roots: RootIdentities,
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

fn allowed() -> bool {
    load_policy().is_ok_and(|policy| policy.allows(Tier::Cleanup))
}

const DENIED: &str = "Turn on “Clean up repos and package caches” on this machine first.";
const CHANGED: &str = "The cache changed. Scan the machine again.";
const BUSY: &str = "Finish installs and builds on this machine, then scan again.";

async fn inspect(tool: Tool, stop: &Cancel) -> Option<(programs::Program, Cache)> {
    let program = programs::resolve(tool, stop).await?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let scan = stop.child();
    let stop = scan.clone();
    std::thread::Builder::new()
        .spawn(move || {
            super::priority::run_in_background();
            let cache = folders::measure(&program, &stop);
            let _ = sender.send((program, cache));
        })
        .ok()?;
    let result = tokio::time::timeout(super::TIME_LIMIT / 2, receiver).await;
    scan.cancel();
    let (program, cache) = result.ok()?.ok()?;
    Some((program, cache?))
}

pub async fn scan(scanner: &Scanner, stop: &Cancel) -> Outcome {
    if !allowed() {
        return skipped(DENIED);
    }
    let mut caches = Vec::new();
    for tool in [Tool::Pnpm, Tool::Go] {
        if let Some((_, mut cache)) = inspect(tool, stop).await {
            if tool == Tool::Pnpm {
                cache.blocked = projects::blocked(&cache.path, scanner, stop).await;
            }
            caches.push(cache);
        }
    }
    Outcome::Measured { caches }
}

pub async fn clean(scanner: &Scanner, tool: Tool, stamp: &str, stop: &Cancel) -> Outcome {
    static CLEANING: Mutex<()> = Mutex::const_new(());
    let Ok(_guard) = CLEANING.try_lock() else {
        return skipped("Another cache cleanup is running. Scan again when it finishes.");
    };
    if !allowed() {
        return skipped(DENIED);
    }
    if !programs::idle(tool).await {
        return skipped(BUSY);
    }
    let Some((program, cache)) = inspect(tool, stop).await else {
        return skipped(CHANGED);
    };
    if cache.stamp != stamp {
        return skipped(CHANGED);
    }
    if programs::resolve(tool, stop).await.as_ref() != Some(&program) {
        return skipped(CHANGED);
    }
    if tool == Tool::Pnpm
        && let Some(message) = projects::blocked(&cache.path, scanner, stop).await
    {
        return Outcome::Skipped { message };
    }
    if !programs::idle(tool).await {
        return skipped(BUSY);
    }
    if !allowed() {
        return skipped(DENIED);
    }
    if stop.is_cancelled()
        || !folders::safe(&program)
        || folders::identities(&program).as_ref() != Some(&cache.roots)
    {
        return skipped(CHANGED);
    }
    audit::write(AuditEntry::PackageCacheCleanup {
        tool,
        path: cache.path,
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
