use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::Instant;

use crate::history::permitted_tools;
use crate::history::private_sessions::are_shared;
use crate::hub::rpc::HubClient;
use crate::log;
use crate::paths;
use crate::process::{Cancel, ToolProcesses, signal_group};
use crate::protocol::{AgentRequest, HistoryTool, T3CodeTurn, T3ThreadAnswer};

const VERSION_INTERVAL: Duration = Duration::from_secs(10 * 60);
const REPORT_RETRY_DELAY: Duration = Duration::from_secs(10 * 60);
const FIRST_FAILURE_REST: Duration = Duration::from_secs(60);
const LONGEST_FAILURE_REST: Duration = Duration::from_secs(60 * 60);
const RESTS_PER_READ: u32 = 40;
const OUTPUT_LIMIT: u64 = 1024 * 1024;
const LONGEST_THREAD_ID: usize = 200;
const LONGEST_VERSION: usize = 64;

#[derive(Clone, Copy)]
struct Patience {
    answer: Duration,
    exit: Duration,
}

const PATIENCE: Patience = Patience {
    answer: Duration::from_secs(30),
    exit: Duration::from_secs(5),
};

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

fn find_program(name: &str, path: Option<&OsStr>, home: &Path) -> Option<PathBuf> {
    path.map(std::env::split_paths)
        .into_iter()
        .flatten()
        .filter(|directory| directory.is_absolute())
        .chain([home.join(".local/bin")])
        .map(|directory| directory.join(name))
        .find(|program| program.is_file())
}

pub fn find_installed(name: &str) -> Option<PathBuf> {
    find_program(
        name,
        std::env::var_os("PATH").as_deref(),
        Path::new(&paths::home()),
    )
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
    let is_version = version.len() <= LONGEST_VERSION
        && version.starts_with(|first: char| first.is_ascii_digit())
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".+-".contains(&byte));

    is_version.then(|| version.to_string())
}

async fn read_output(mut pipe: impl AsyncRead + Unpin) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();

    (&mut pipe)
        .take(OUTPUT_LIMIT + 1)
        .read_to_end(&mut output)
        .await?;
    tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await?;

    Ok(output)
}

fn within_limit(output: Output) -> io::Result<Output> {
    if output.stdout.len().max(output.stderr.len()) as u64 > OUTPUT_LIMIT {
        return Err(io::ErrorKind::FileTooLarge.into());
    }

    Ok(output)
}

async fn run(
    launcher: &Path,
    args: &[&str],
    patience: Patience,
    stop: &Cancel,
) -> io::Result<Output> {
    if stop.is_cancelled() {
        return Err(io::ErrorKind::Interrupted.into());
    }

    let processes = ToolProcesses::start(
        Command::new(launcher)
            .args(args)
            .current_dir("/")
            .stdin(Stdio::null()),
    )?;
    let leader = processes.leader();
    let finishing = processes.finish(read_output, read_output);

    tokio::pin!(finishing);

    let stopped = tokio::select! {
        biased;
        finished = &mut finishing => return finished.and_then(within_limit),
        () = stop.cancelled() => io::ErrorKind::Interrupted,
        () = tokio::time::sleep(patience.answer) => io::ErrorKind::TimedOut,
    };

    if let Some(leader) = leader {
        signal_group(leader, libc::SIGTERM);
    }

    let _ = tokio::time::timeout(patience.exit, finishing).await;

    Err(stopped.into())
}

pub async fn read_limits(stop: &Cancel) -> io::Result<Vec<u8>> {
    let launcher = find_installed("t3").ok_or(io::ErrorKind::NotFound)?;
    let finished = run(&launcher, &["usage", "limits"], PATIENCE, stop).await?;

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
    client: &HubClient,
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
    client: &HubClient,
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
            && !(are_shared(
                std::mem::take(&mut named),
                permitted_tools(collected_tools),
                stop.clone(),
            )
            .await
                && !permitted_tools(collected_tools).is_empty())
        {
            answer = Some(T3ThreadAnswer::Failed {
                thread: thread.clone(),
            });
        }

        let turn = tokio::select! {
            biased;
            () = stop.cancelled() => return,
            turn = send(client, version, answer.take()) => turn,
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
                let found = read_thread(launcher, thread.clone(), PATIENCE, stop).await;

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
    mut reads_threads: watch::Receiver<bool>,
    collected_tools: watch::Receiver<Vec<HistoryTool>>,
    stop: Cancel,
) {
    tokio::select! {
        () = stop.cancelled() => return,
        supported = reads_threads.wait_for(|supported| *supported) => if supported.is_err() {
            return;
        },
    }

    follow(&client, &collected_tools, &stop).await;
}

#[cfg(test)]
mod tests;
