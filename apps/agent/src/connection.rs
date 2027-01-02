//! Staying connected to the hub: one session per connection, following the hub's commands, with
//! reconnection and backoff between sessions.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tokio::sync::watch;

use crate::cancel::Cancel;
use crate::config::{
    AgentConfig, ConfigUnavailable, bind_pairing, check_pairing, load_agent_config,
};
use crate::core_protocol::{CoreCommand, CoreRequest};
use crate::features::{Features, Recovery, Replacement};
use crate::hub::post_quantum;
use crate::hub::rpc::{HubClient, RpcError, StreamItem};
use crate::live_usage;
use crate::log;
use crate::machine::read_machine_info;
use crate::usage::UsageReader;

/// Sent every `heartbeatSeconds`. The hub ends a connection that goes quiet.
const HEARTBEAT: Duration = Duration::from_secs(15);
const FIRST_RETRY_DELAY: Duration = Duration::from_secs(1);
const MAXIMUM_RETRY_DELAY: Duration = Duration::from_secs(15);
/// Disk space and load change slowly, and a minute keeps the dashboard current enough.
const USAGE_INTERVAL: Duration = Duration::from_secs(60);
/// A connection that lasted this long was healthy, so the next retry starts from the shortest delay.
const HEALTHY_CONNECTION: Duration = Duration::from_secs(60);

pub enum AgentStopped {
    NotPaired,
    /// The hub no longer accepts this machine's token, usually because it was removed.
    MachineRemoved,
    ConfigUnavailable(ConfigUnavailable),
    /// The owner stopped the agent, such as with Ctrl-C or the service manager.
    Stopped,
    PairingChanged,
    Updated {
        executable: Replacement,
    },
}

enum SessionEnd {
    Closed,
    Disconnected(String),
    MachineRemoved,
    Updated(Replacement),
}

fn follow_connection_settings(
    command: &Value,
    config: &AgentConfig,
    client: &HubClient,
    live_usage_seconds: &watch::Sender<Option<u64>>,
) {
    if let Ok(CoreCommand::Configure(settings)) = CoreCommand::deserialize(command) {
        client.compress_up_to(settings.decompressed_message_limit);
        if let (Some(pinned), Some(fingerprint)) =
            (&config.certificate_pem, &settings.post_quantum_fingerprint)
        {
            post_quantum::learn(pinned, fingerprint);
        }
        live_usage_seconds.send_if_modified(|seconds| {
            std::mem::replace(seconds, settings.schedule.live_usage_seconds)
                != settings.schedule.live_usage_seconds
        });
    }
}

/// One connection to the hub: follows its commands until the connection ends.
async fn run_session(
    config: &AgentConfig,
    stopping: &Cancel,
    features: &Features,
    usage_reader: &UsageReader,
) -> SessionEnd {
    let client = match stopping.unless_cancelled(HubClient::connect(config)).await {
        None => return SessionEnd::Closed,
        Some(Ok(client)) => Arc::new(client),
        Some(Err(error)) => return SessionEnd::Disconnected(error),
    };

    log::info("Connected to hub");

    let prepared = stopping
        .unless_cancelled(async {
            features.prepare(&client).await;
            read_machine_info().await
        })
        .await;
    let Some(mut info) = prepared else {
        client.close().await;
        return SessionEnd::Closed;
    };
    let (session, capabilities) = features.begin(&client, &mut info);
    let live_usage_seconds = watch::channel(None).0;
    let live_usage = tokio::spawn(live_usage::report(
        client.clone(),
        live_usage_seconds.subscribe(),
    ));
    let usage = {
        let client = client.clone();
        let reader = usage_reader.clone();
        let mut reports = session.usage_reports();
        let virtual_machine = info.system.hypervisor.is_some();

        tokio::spawn(async move {
            loop {
                let report = reports.complete(reader.read(virtual_machine).await).await;

                if let Err(error) = client.call(report).await {
                    log::warning("Could not report system usage", error);
                }

                tokio::time::sleep(USAGE_INTERVAL).await;
            }
        })
    };
    // The owner may change the policy at any time, so each heartbeat checks it.
    let heartbeat = {
        let client = client.clone();
        let session = session.clone();

        tokio::spawn(async move {
            loop {
                match client.call(CoreRequest::Heartbeat(())).await {
                    Ok(_) => session.heard_from_hub(),
                    Err(error) => log::warning("Could not send a heartbeat", error),
                }

                session.advertise().await;

                tokio::select! {
                    () = tokio::time::sleep(HEARTBEAT) => {}
                    () = session.capabilities_may_have_changed() => {}
                }
            }
        })
    };
    let end = match client.stream(CoreRequest::Connect { info, capabilities }) {
        Err(error) => SessionEnd::Disconnected(error.to_string()),
        Ok(mut commands) => loop {
            let item = tokio::select! {
                item = commands.recv() => item,
                _ = client.dropped.cancelled() => break SessionEnd::Disconnected("The connection to the hub closed".into()),
                _ = stopping.cancelled() => break SessionEnd::Closed,
                // Ends as updated below, once running actions have finished.
                () = session.ready_to_restart() => break SessionEnd::Closed,
            };

            match item {
                Some(StreamItem::Value(_)) if check_pairing().is_err() => break SessionEnd::Closed,
                Some(StreamItem::Value(command)) => {
                    follow_connection_settings(&command, config, &client, &live_usage_seconds);
                    session.handle(command).await;
                }
                Some(StreamItem::End(Ok(()))) => break SessionEnd::Closed,
                Some(StreamItem::End(Err(error))) if error.is_tagged("Unauthorised") => {
                    break SessionEnd::MachineRemoved;
                }
                Some(StreamItem::End(Err(RpcError::Disconnected))) | None => {
                    break SessionEnd::Disconnected("The connection to the hub closed".into());
                }
                Some(StreamItem::End(Err(error))) => {
                    break SessionEnd::Disconnected(error.to_string());
                }
            }
        },
    };

    usage.abort();
    heartbeat.abort();

    if matches!(end, SessionEnd::Disconnected(_)) {
        features.lost_hub();
    }

    client.stop_retries.cancel();
    live_usage.abort();
    session.shut_down().await;
    client.close().await;

    match session.replacement() {
        Some(executable) => SessionEnd::Updated(executable),
        None => end,
    }
}

pub async fn run_agent(shutdown: Cancel, recovery: Arc<Recovery>) -> AgentStopped {
    let stopping = shutdown.child();
    let running = stay_connected(stopping.clone(), recovery.clone());
    tokio::pin!(running);
    let result = tokio::select! {
        result = &mut running => result,
        () = async {
            while check_pairing().is_ok() {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        } => {
            stopping.cancel();
            match running.await {
                updated @ AgentStopped::Updated { .. } => updated,
                _ => AgentStopped::PairingChanged,
            }
        }
        Some(executable) = recovery.timeout() => {
            stopping.cancel();
            running.await;
            AgentStopped::Updated { executable }
        }
    };
    if shutdown.is_cancelled() {
        AgentStopped::Stopped
    } else {
        result
    }
}

async fn stay_connected(stopping: Cancel, recovery: Arc<Recovery>) -> AgentStopped {
    let config = match load_agent_config() {
        Err(error) => return AgentStopped::ConfigUnavailable(error),
        Ok(None) => return AgentStopped::NotPaired,
        Ok(Some(config)) => bind_pairing(config),
    };

    let features = Features::start(config, recovery).await;
    let stopped = features
        .recover_beside(keep_connecting(config, &stopping, &features))
        .await;

    features.stop().await;
    stopped
}

async fn keep_connecting(
    config: &AgentConfig,
    stopping: &Cancel,
    features: &Features,
) -> AgentStopped {
    let usage_reader = UsageReader::default();
    let mut delay = FIRST_RETRY_DELAY;

    loop {
        let started = Instant::now();

        match run_session(config, stopping, features, &usage_reader).await {
            SessionEnd::MachineRemoved if check_pairing().is_err() => {
                return AgentStopped::PairingChanged;
            }
            SessionEnd::MachineRemoved => return AgentStopped::MachineRemoved,
            SessionEnd::Updated(executable) => return AgentStopped::Updated { executable },
            _ if stopping.is_cancelled() => return AgentStopped::Stopped,
            SessionEnd::Closed => log::info("The hub closed the connection"),
            SessionEnd::Disconnected(reason) => log::warning("Disconnected from hub", reason),
        }

        features.lost_hub();

        if started.elapsed() > HEALTHY_CONNECTION {
            delay = FIRST_RETRY_DELAY;
        }

        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = stopping.cancelled() => return AgentStopped::Stopped,
        }

        delay = (delay * 2).min(MAXIMUM_RETRY_DELAY);
    }
}
