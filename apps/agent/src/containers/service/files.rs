use std::collections::BTreeSet;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Docker, INCOMPLETE, Result, array, docker, text};
use crate::time::Utc;

const SECRETS: &str = "Use Compose to update this service. FleetFrog can't copy its secrets.";
const LIMIT: usize = 64;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeFiles {
    pub count: usize,
    pub paths: Vec<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Files {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<RuntimeFiles>,
    pub count: usize,
    pub paths: Vec<String>,
    pub fingerprint: String,
}

fn nanos(timestamp: &str) -> Option<i128> {
    let seconds = Utc::parse(timestamp)?.millis().div_euclid(1000);
    let fraction = timestamp.split_once('.').map_or("", |(_, digits)| {
        digits.split(['Z', '+', '-']).next().unwrap_or_default()
    });
    if fraction.len() > 9 {
        return None;
    }
    Some(i128::from(seconds) * 1_000_000_000 + format!("{fraction:0<9}").parse::<i128>().ok()?)
}

fn at_start(started: &str, modified: &str) -> bool {
    let (Some(start), Some(time)) = (nanos(started), nanos(modified)) else {
        return true;
    };
    time <= start || (time % 1_000_000_000 == 0 && time - start <= 1_000_000_000)
}

pub(super) fn temporary(path: &str) -> bool {
    ["/tmp", "/var/tmp", "/run", "/var/run", "/dev"]
        .iter()
        .any(|dir| std::path::Path::new(path).starts_with(dir))
}

async fn stat(docker: Docker<'_>, id: &str, path: &str) -> Option<Value> {
    let args = docker::query(&[("path", path)]);
    let mut conn = super::super::open(
        docker.0,
        "HEAD",
        &format!("/containers/{id}/archive?{args}"),
    )
    .await
    .ok()?;
    let head = crate::http::read_head(&mut conn).await.ok()?;
    if head.status != 200 {
        return None;
    }
    let bytes = STANDARD
        .decode(head.header("X-Docker-Container-Path-Stat")?)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn secret(path: &str) -> bool {
    path == "/run/secrets" || path.starts_with("/run/secrets/")
}

fn mounted(path: &str, mounts: &[Value]) -> bool {
    mounts.iter().any(|mount| {
        mount["Destination"]
            .as_str()
            .is_some_and(|root| std::path::Path::new(path).starts_with(root))
    })
}

pub(super) async fn changed_paths(
    docker: Docker<'_>,
    container: &Value,
) -> Result<BTreeSet<String>> {
    let id = docker::id(text(&container["Id"])?)?;
    let mounts = array(&container["Mounts"])?;
    for mount in mounts {
        if secret(text(&mount["Destination"])?) {
            return Err(SECRETS);
        }
    }
    let changes = docker
        .read(&format!("/containers/{id}/changes"))
        .await?
        .ok_or(INCOMPLETE)?;
    let mut paths = BTreeSet::new();
    for change in array(&changes)? {
        let path = text(&change["Path"])?;
        if secret(path) {
            return Err(SECRETS);
        }
        if change["Kind"] != 2 && !mounted(path, mounts) {
            paths.insert(path.to_owned());
        }
    }
    Ok(paths)
}

pub(super) async fn check(docker: Docker<'_>, container: &Value) -> Result<Files> {
    let paths = changed_paths(docker, container).await?;
    review_paths(docker, container, &paths).await
}

pub(super) async fn review_paths(
    docker: Docker<'_>,
    container: &Value,
    paths: &BTreeSet<String>,
) -> Result<Files> {
    let id = docker::id(text(&container["Id"])?)?;
    let started = text(&container["State"]["StartedAt"])?;
    let until = tokio::time::Instant::now() + Duration::from_secs(5);
    let changed: Vec<_> = paths
        .iter()
        .map(String::as_str)
        .filter(|path| !temporary(path))
        .collect();
    let mut risks = Vec::new();
    let mut runtime = RuntimeFiles::default();
    for (index, path) in paths.iter().map(String::as_str).enumerate() {
        if index < LIMIT
            && tokio::time::Instant::now() < until
            && let Ok(Some(info)) = tokio::time::timeout_at(until, stat(docker, id, path)).await
            && let Some(mode) = info["mode"].as_u64()
        {
            if mode & (1 << 31) != 0 {
                continue;
            }
            if info["mtime"]
                .as_str()
                .is_some_and(|at| !at_start(started, at))
            {
                if !temporary(path) {
                    runtime.count += 1;
                    if runtime.paths.len() < 10 {
                        runtime.paths.push(path.to_owned());
                    }
                }
                continue;
            }
        }
        risks.push(path);
    }
    let fingerprint = if changed.is_empty() && risks.is_empty() {
        String::new()
    } else {
        crate::sha256_hex(&serde_json::to_vec(&(changed, &risks)).map_err(|_| INCOMPLETE)?)
    };
    Ok(Files {
        count: risks.len(),
        paths: risks.into_iter().take(10).map(str::to_owned).collect(),
        fingerprint,
        runtime: (runtime.count > 0).then_some(runtime),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compose_tar_times_can_round_forward_past_startup() {
        let first = "2026-12-29T19:14:16.605077491Z";
        let copied = "2026-12-30T05:14:17+10:00";
        let pid = "2026-12-30T05:14:16.88232254+10:00";
        let restart = "2026-12-29T19:14:17.815177133Z";
        assert!(at_start(first, copied));
        assert!(!at_start(first, pid));
        assert!(at_start(restart, copied));
        assert!(at_start(restart, pid));
        assert!(!at_start(restart, "2026-12-30T05:14:18.090154627+10:00"));
        assert!(!at_start(restart, "2026-12-30T05:14:18.090306446+10:00"));
        for start in [
            "2026-12-30T05:14:16.999999999+10:00",
            "2026-12-30T05:14:16.000000001+10:00",
        ] {
            assert!(at_start(start, copied));
            assert!(at_start(start, start));
            assert!(!at_start(start, "2026-12-30T05:14:17.000000001+10:00"));
            assert!(!at_start(start, "2026-12-30T05:14:18+10:00"));
        }
        assert!(secret("/run/secrets/password"));
        assert!(!secret("/run/secrets-old"));
    }
}
