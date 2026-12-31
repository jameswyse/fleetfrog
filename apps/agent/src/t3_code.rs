mod address;
mod pictures;
pub mod projects;
mod server;

use std::io;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::Instant;

use self::address::find_program;
use crate::cancel::Cancel;
use crate::history::permitted_tools;
use crate::history::private_sessions::are_shared;
use crate::hub::rpc::HubClient;
use crate::installed_programs::{self, PATIENCE, Patience, find_installed, is_version};
use crate::log;
use crate::program_reports::ProgramReports;
use crate::protocol::{AgentRequest, HistoryTool, T3CodeTurn, T3ThreadAnswer};

const VERSION_INTERVAL: Duration = Duration::from_secs(10 * 60);
const REPORT_RETRY_DELAY: Duration = Duration::from_secs(10 * 60);
const FIRST_FAILURE_REST: Duration = Duration::from_secs(60);
const LONGEST_FAILURE_REST: Duration = Duration::from_secs(60 * 60);
const RESTS_PER_READ: u32 = 40;
const LONGEST_THREAD_ID: usize = 200;

#[derive(Deserialize)]
struct Shown {
    thread: ShownThread,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShownThread {
    thread_id: String,
    title: String,
    #[serde(default)]
    link: Option<String>,
}

fn is_thread_id(id: &str) -> bool {
    id.len() <= LONGEST_THREAD_ID
        && id.starts_with(|first: char| first.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

fn parse_version(output: &[u8]) -> Option<String> {
    let version = std::str::from_utf8(output)
        .ok()?
        .trim()
        .strip_prefix("t3 v")?;

    is_version(version).then(|| version.to_string())
}

async fn run(
    launcher: &Path,
    args: &[&str],
    patience: Patience,
    stop: &Cancel,
) -> io::Result<Output> {
    let mut command = Command::new(launcher);

    command.args(args).current_dir("/");
    installed_programs::run(&mut command, patience, stop).await
}

pub async fn read_limits(stop: &Cancel) -> io::Result<Vec<u8>> {
    let program = find_program().ok_or(io::ErrorKind::NotFound)?;
    let finished = run(&program, &["usage", "limits"], PATIENCE, stop).await?;

    if !finished.status.success() {
        return Err(io::Error::other("T3 Code could not report its limits"));
    }

    Ok(finished.stdout)
}

async fn read_version(
    launcher: &Path,
    last: Option<String>,
    patience: Patience,
    stop: &Cancel,
) -> Option<String> {
    match run(launcher, &["--version"], patience, stop).await {
        Ok(finished) if finished.status.success() => parse_version(&finished.stdout),
        _ => last,
    }
}

async fn read_thread(
    launcher: &Path,
    thread: String,
    patience: Patience,
    stop: &Cancel,
) -> T3ThreadAnswer {
    let args = ["thread", "show", &thread, "--json", "--messages", "0"];
    let Ok(finished) = run(launcher, &args, patience, stop).await else {
        return T3ThreadAnswer::Failed { thread };
    };

    if !finished.status.success() {
        let gone = format!("Thread {thread} is no longer available");

        return if String::from_utf8_lossy(&finished.stderr).contains(&gone) {
            T3ThreadAnswer::Missing { thread }
        } else {
            T3ThreadAnswer::Failed { thread }
        };
    }

    match serde_json::from_slice::<Shown>(&finished.stdout) {
        Ok(Shown { thread: shown }) if shown.thread_id == thread => T3ThreadAnswer::Read {
            thread,
            title: shown.title,
            link: shown.link,
        },
        _ => T3ThreadAnswer::Failed { thread },
    }
}

fn rest_after(took: Duration, failures: u32) -> Duration {
    let failing = match failures {
        0 => Duration::ZERO,
        _ => FIRST_FAILURE_REST
            .saturating_mul(2_u32.saturating_pow(failures - 1))
            .min(LONGEST_FAILURE_REST),
    };

    failing.max(took * RESTS_PER_READ)
}

async fn send(
    client: Arc<HubClient>,
    version: Option<String>,
    answer: Option<T3ThreadAnswer>,
) -> Result<T3CodeTurn, String> {
    let reply = client
        .call(AgentRequest::ReportT3Code { version, answer })
        .await
        .map_err(|error| error.to_string())?;

    serde_json::from_value(reply).map_err(|error| error.to_string())
}

async fn follow(
    client: &Arc<HubClient>,
    reports: &ProgramReports,
    reads_threads: &watch::Receiver<bool>,
    collected_tools: &watch::Receiver<Vec<HistoryTool>>,
    stop: &Cancel,
) {
    let mut installed: Option<(PathBuf, String)> = None;
    let mut look_again_at = Instant::now();
    let mut reported_absent = false;
    let mut rested_at = Instant::now();
    let mut failures = 0;
    let mut answer = None;
    let mut named = Vec::new();

    while !stop.is_cancelled() {
        if Instant::now() >= look_again_at {
            let last = installed.take().map(|(_, version)| version);

            installed = match find_installed("t3") {
                Some(launcher) => read_version(&launcher, last, PATIENCE, stop)
                    .await
                    .map(|version| (launcher, version)),
                None => None,
            };
            look_again_at = Instant::now() + VERSION_INTERVAL;
        }

        if installed.is_none() && reported_absent {
            pause(look_again_at, stop).await;
            continue;
        }

        let version = installed.as_ref().map(|(_, version)| version.clone());

        reported_absent = false;

        if let Some(T3ThreadAnswer::Read { thread, .. }) = &answer
            && !(are_shared(std::mem::take(&mut named), collected_tools, stop.clone()).await
                && !permitted_tools(collected_tools).is_empty())
        {
            answer = Some(T3ThreadAnswer::Failed {
                thread: thread.clone(),
            });
        }

        let turn = tokio::select! {
            biased;
            () = stop.cancelled() => return,
            turn = reports.send(reads_threads, send(client.clone(), version, answer.take())) => turn,
        };
        let Some(turn) = turn else {
            pause(Instant::now() + REPORT_RETRY_DELAY, stop).await;
            continue;
        };
        let wait = match (turn, &installed) {
            (Ok(_), None) => {
                reported_absent = true;
                continue;
            }
            (Ok(T3CodeTurn::Wait { seconds }), _) => Duration::from_secs(seconds),
            (Ok(T3CodeTurn::Read { thread, .. }), _) if !is_thread_id(&thread) => {
                answer = Some(T3ThreadAnswer::Failed { thread });
                FIRST_FAILURE_REST
            }
            (Ok(T3CodeTurn::Read { thread, sessions }), Some((launcher, _))) => {
                pause(rested_at, stop).await;

                if permitted_tools(collected_tools).is_empty() {
                    pause(Instant::now() + VERSION_INTERVAL, stop).await;
                    continue;
                }

                let started = Instant::now();
                let program = find_program().unwrap_or_else(|| launcher.clone());
                let found = read_thread(&program, thread.clone(), PATIENCE, stop).await;

                if stop.is_cancelled() {
                    return;
                }

                failures = match found {
                    T3ThreadAnswer::Failed { .. } => failures + 1,
                    _ => 0,
                };

                if failures == 1 {
                    log::warning_only("T3 Code could not read a thread");
                }

                rested_at = Instant::now() + rest_after(started.elapsed(), failures);
                answer = Some(found);
                named = sessions;
                continue;
            }
            (Err(error), _) => {
                log::warning("Could not report T3 Code", error);
                REPORT_RETRY_DELAY
            }
        };

        pause(Instant::now() + wait, stop).await;
    }
}

async fn pause(until: Instant, stop: &Cancel) {
    tokio::select! {
        () = stop.cancelled() => {}
        () = tokio::time::sleep_until(until) => {}
    }
}

pub async fn report(
    client: Arc<HubClient>,
    reports: ProgramReports,
    mut reads_threads: watch::Receiver<bool>,
    collected_tools: watch::Receiver<Vec<HistoryTool>>,
    stop: Cancel,
) {
    let allowed = reads_threads.clone();

    loop {
        let started = stop
            .unless_cancelled(reads_threads.wait_for(|reads| *reads))
            .await
            .is_some_and(|started| started.is_ok());

        if !started {
            return;
        }

        tokio::select! {
            () = follow(&client, &reports, &allowed, &collected_tools, &stop) => return,
            stopped = reads_threads.wait_for(|reads| !*reads) => {
                if stopped.is_err() {
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
