use super::{Job, Reply, Running, access};
use crate::{config::AgentConfig, http::Stream, hub::rpc, protocol::Tier};
use aws_lc_rs::digest::{self, Context, SHA256};
use futures_util::{SinkExt, StreamExt};
use std::{
    io::{self, Read, Write},
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Message;

const CHUNK: usize = 128 * 1024;
const WINDOW: u64 = 4 * 1024 * 1024;
const LOST: &str = "The connection stopped. Review the files to try again.";
const TRUST: &str =
    "Couldn't verify the other machine. Check that both machines joined the same transfer group.";
const CHANGED: &str = "The files or permissions changed. Review the transfer again.";

enum Failure {
    Disconnected,
    Stopped(String),
}
impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Self::Disconnected
    }
}
impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self::Stopped(message)
    }
}

fn check(job: &Job, run: &Running) -> Result<(), Failure> {
    let settings = access::allowed(job.tier)?;
    if run.cancel.is_cancelled()
        || job.identity != settings.identity
        || !job.plan.still_allowed(&settings, job.tier)
    {
        return Err(Failure::Stopped(CHANGED.into()));
    }
    Ok(())
}

async fn copy(
    job: &Job,
    run: &Running,
    stream: &mut Stream,
    done: &mut usize,
) -> Result<(), Failure> {
    let plan = &job.plan;
    let send = job.tier == Tier::Send;
    let manifest = &plan.manifest;
    let encoded = serde_json::to_vec(manifest).map_err(|_| CHANGED.to_string())?;
    let summary = digest::digest(&SHA256, &encoded);
    if send {
        plan.check_directories()?;
        stream.write_all(summary.as_ref()).await?;
        stream.flush().await?;
        *done = stream.read_u32().await? as usize;
        if *done > manifest.files.len() {
            return Err(Failure::Stopped(CHANGED.into()));
        }
    } else {
        let mut expected = [0; 32];
        stream.read_exact(&mut expected).await?;
        if expected != summary.as_ref() {
            return Err(Failure::Stopped(CHANGED.into()));
        }
        plan.space(*done)?;
        stream.write_u32(*done as u32).await?;
        stream.flush().await?;
    }
    let mut bytes = manifest.files[..*done].iter().map(|f| f.size).sum::<u64>();
    let mut buffer = vec![0u8; CHUNK];
    for (i, item) in manifest.files.iter().enumerate().skip(*done) {
        check(job, run)?;
        let mut checked = Instant::now();
        let mut source = if send { Some(plan.source(i)?) } else { None };
        let mut draft = if send { None } else { Some(plan.draft(i)?) };
        if let Some(file) = &draft {
            file.track()?;
        }
        let mut hash = Context::new(&SHA256);
        let mut remaining = item.size;
        while remaining > 0 {
            if checked.elapsed() >= Duration::from_secs(1) {
                check(job, run)?;
                checked = Instant::now();
            }
            let n = remaining.min(CHUNK as u64) as usize;
            let data = &mut buffer[..n];
            if let Some(file) = &mut source {
                file.read_exact(data)
                    .map_err(|_| format!("Couldn't read {}. Review the files again.", item.path))?;
                stream.write_all(data).await?;
            } else if let Some(draft) = &mut draft {
                stream.read_exact(data).await?;
                draft.file.write_all(data).map_err(|_| {
                    "Couldn't write the file. Check the free space and try again.".to_string()
                })?;
            }
            hash.update(data);
            remaining -= n as u64;
            bytes += n as u64;
            if (item.size - remaining).is_multiple_of(WINDOW) {
                if send {
                    stream.flush().await?;
                    stream.read_u8().await?;
                } else {
                    stream.write_u8(1).await?;
                    stream.flush().await?;
                }
            }
            run.update(Reply::Running { bytes });
        }
        if let Some(file) = source {
            plan.verify(i, &file)?;
            stream.write_all(hash.finish().as_ref()).await?;
        } else if let Some(draft) = draft {
            let mut expected = [0; 32];
            stream.read_exact(&mut expected).await?;
            if expected != hash.finish().as_ref() {
                return Err(Failure::Stopped(
                    "The file checksum didn't match. Try again.".into(),
                ));
            }
            check(job, run)?;
            draft.commit()?;
            *done = i + 1;
        }
    }
    stream.flush().await?;
    if send {
        stream.read_u8().await?;
    } else {
        stream.write_u8(1).await?;
        stream.flush().await?;
        let _ = stream.shutdown().await;
        let _ = tokio::time::timeout(Duration::from_secs(2), stream.read_u8()).await;
    }
    Ok(())
}

async fn attempt(
    job: &Job,
    config: &AgentConfig,
    run: &Running,
    done: &mut usize,
) -> Result<(), Failure> {
    check(job, run)?;
    let socket = rpc::socket(config, Some(&job.plan.manifest.id))
        .await
        .map_err(|_| Failure::Disconnected)?;
    let (mut sink, mut source) = socket.split();
    let (client, bridge) = tokio::io::duplex(CHUNK * 2);
    let (mut reader, mut writer) = tokio::io::split(bridge);
    let incoming = async {
        while let Some(Ok(message)) = source.next().await {
            match message {
                Message::Binary(data) => writer.write_all(&data).await?,
                Message::Ping(_) | Message::Pong(_) => continue,
                _ => break,
            }
        }
        Err(Failure::Disconnected)
    };
    let outgoing = async {
        let mut buffer = vec![0; CHUNK];
        loop {
            let n = reader.read(&mut buffer).await?;
            if n == 0 {
                break;
            }
            sink.send(Message::binary(buffer[..n].to_vec()))
                .await
                .map_err(|_| Failure::Disconnected)?;
        }
        Err(Failure::Disconnected)
    };
    let communicate = async {
        let mut stream = job
            .identity
            .connect(client, &job.peer, job.tier == Tier::Send)
            .await
            .map_err(|e| {
                if e.kind() == io::ErrorKind::InvalidData || e.kind() == io::ErrorKind::Other {
                    Failure::Stopped(TRUST.into())
                } else {
                    Failure::Disconnected
                }
            })?;
        copy(job, run, &mut stream, done).await
    };
    let watchdog = async {
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            if run.idle() > Duration::from_secs(60) {
                return Err(Failure::Disconnected);
            }
        }
    };
    tokio::select! {
        biased;
        result=communicate=>result,
        result=incoming=>result,
        result=outgoing=>result,
        result=watchdog=>result,
    }
}

pub async fn execute(job: Job, config: AgentConfig, run: &Running) -> Reply {
    let mut done = 0;
    let result = run
        .cancel
        .unless_cancelled(retry(&job, &config, run, &mut done))
        .await;
    finish(
        result,
        &run.cancel,
        job.tier,
        done,
        job.plan.manifest.files.len(),
    )
}

fn finish(
    result: Option<Reply>,
    cancel: &crate::process::Cancel,
    tier: Tier,
    done: usize,
    total: usize,
) -> Reply {
    if matches!(result, Some(Reply::Complete)) || (tier == Tier::Receive && done == total) {
        return Reply::Complete;
    }
    result
        .filter(|_| !cancel.is_cancelled())
        .unwrap_or(Reply::Cancelled)
}

async fn retry(job: &Job, config: &AgentConfig, run: &Running, done: &mut usize) -> Reply {
    let mut lost_since = None;
    let mut attempts = 0;
    let mut previous = 0;
    loop {
        if lost_since.is_some() {
            run.update(Reply::Reconnecting {
                bytes: job.plan.manifest.files[..*done]
                    .iter()
                    .map(|f| f.size)
                    .sum(),
            });
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        match attempt(job, config, run, done).await {
            Ok(()) => return Reply::Complete,
            Err(Failure::Disconnected)
                if job.tier == Tier::Receive && *done == job.plan.manifest.files.len() =>
            {
                return Reply::Complete;
            }
            Err(Failure::Disconnected) => {
                if *done > previous {
                    previous = *done;
                    attempts = 0;
                }
                attempts += 1;
                if matches!(run.status(),Reply::Running{bytes} if bytes>0) {
                    lost_since = None;
                }
                if attempts >= 48
                    || lost_since.get_or_insert_with(Instant::now).elapsed()
                        >= Duration::from_secs(90)
                {
                    return Reply::Failed {
                        message: LOST.into(),
                    };
                }
            }
            Err(Failure::Stopped(message)) => return Reply::Failed { message },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn transfer_cancel_during_a_buffered_copy_keeps_the_last_commit() {
        for done in [1, 2] {
            let cancel = crate::process::Cancel::new();
            let result = cancel
                .unless_cancelled(async {
                    cancel.cancel();
                    Reply::Failed {
                        message: CHANGED.into(),
                    }
                })
                .await;
            let reply = finish(result, &cancel, Tier::Receive, done, 2);
            if done == 2 {
                assert!(matches!(reply, Reply::Complete));
            } else {
                assert!(matches!(reply, Reply::Cancelled));
            }
        }
    }

    #[tokio::test]
    async fn cancelling_while_waiting_for_the_sender_to_close_cannot_undo_the_last_commit() {
        let cancel = crate::process::Cancel::new();
        let mut done = 0;
        let result = cancel
            .unless_cancelled(async {
                done += 1;
                cancel.cancel();
                std::future::pending::<Reply>().await
            })
            .await;
        assert!(matches!(
            finish(result, &cancel, Tier::Receive, done, 1),
            Reply::Complete
        ));
        assert!(matches!(
            finish(None, &cancel, Tier::Receive, done, 2),
            Reply::Cancelled
        ));
    }
}
