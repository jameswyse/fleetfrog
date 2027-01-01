use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::task::JoinHandle;

use crate::config::AgentConfig;
use crate::core_protocol::{CoreRequest, MachineInfo, SystemUsage};
use crate::hub::rpc::HubClient;
use crate::log;
use crate::update::{UPDATES_ITSELF, release_version};
use crate::version::AGENT_VERSION;
use crate::windows_clock::awake_for;
use crate::windows_service::{
    CONNECTED, CONNECTED_STEADILY, DISCONNECTED, Places, record_connection, serving,
};
use crate::windows_updater::{self, UpdateFailure};

const BETWEEN_FAILURE_CHECKS: Duration = Duration::from_secs(5);
const STEADY: Duration = Duration::from_secs(2 * 60);

pub fn updates_itself() -> bool {
    UPDATES_ITSELF && serving().is_some() && windows_updater::is_installed()
}

pub enum Replacement {}

pub struct Recovery;

impl Recovery {
    pub async fn timeout(&self) -> Option<Replacement> {
        std::future::pending().await
    }
}

pub struct Features;

impl Features {
    pub async fn start(_config: &AgentConfig, _recovery: Arc<Recovery>) -> Features {
        Features
    }

    pub async fn recover_beside<T>(&self, connect: impl Future<Output = T>) -> T {
        connect.await
    }

    pub async fn prepare(&self, _client: &HubClient) {}

    pub fn begin(&self, client: &Arc<HubClient>, _info: &mut MachineInfo) -> (Arc<Session>, Value) {
        let updates_itself = updates_itself();
        let capabilities = json!({
            "allowedTiers": if updates_itself { &["update"][..] } else { &[] },
            "policyReadable": true,
            "updatesItself": updates_itself,
            "reportsLiveUsage": true,
        });
        let session = Session {
            client: client.clone(),
            heartbeats: Heartbeats::default(),
            failure_reports: serving()
                .map(|places| tokio::spawn(report_update_failures(client.clone(), places))),
        };

        (Arc::new(session), capabilities)
    }

    pub fn lost_hub(&self) {
        record_connection(DISCONNECTED);
    }

    pub async fn stop(&self) {}
}

async fn report_update_failures(client: Arc<HubClient>, places: &'static Places) {
    loop {
        if let Some(failure) = UpdateFailure::unreported(places)
            && settle_failure(&client, &failure).await
            && let Err(error) = failure.mark_reported(places)
        {
            log::warning("Could not note the reported update failure", error);
            return;
        }

        tokio::time::sleep(BETWEEN_FAILURE_CHECKS).await;
    }
}

async fn settle_failure(client: &HubClient, failure: &UpdateFailure) -> bool {
    if failure.version == AGENT_VERSION {
        return true;
    }

    match client.call(CoreRequest::TargetVersion(())).await {
        Ok(target) if release_version(&target) == Some(failure.version.as_str()) => {
            report_failure(client, failure).await
        }
        Ok(_) => true,
        Err(_) => false,
    }
}

async fn report_failure(client: &HubClient, failure: &UpdateFailure) -> bool {
    let reported = client
        .call(CoreRequest::ReportUpdateFailure {
            version: failure.version.clone(),
            message: failure.message.clone(),
            rolled_back: failure.rolled_back.then_some(true),
        })
        .await;

    if let Err(error) = &reported {
        log::warning("Could not report the failed update", error);
    }

    reported.is_ok()
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Command {
    Update {
        version: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Default)]
struct Heartbeats {
    first: OnceLock<Duration>,
}

impl Heartbeats {
    fn heard(&self, now: Duration) -> &'static str {
        let first = *self.first.get_or_init(|| now);

        if now.saturating_sub(first) >= STEADY {
            CONNECTED_STEADILY
        } else {
            CONNECTED
        }
    }
}

pub struct Session {
    client: Arc<HubClient>,
    heartbeats: Heartbeats,
    failure_reports: Option<JoinHandle<()>>,
}

impl Session {
    pub async fn handle(self: &Arc<Self>, command: Value) {
        let Ok(Command::Update { version }) = Command::deserialize(command) else {
            return;
        };

        log::info(&format!("Asking the updater for {version}"));

        if let Err(message) = windows_updater::ask_for(&version) {
            log::warning("Could not update the agent", &message);

            let client = self.client.clone();

            tokio::spawn(async move {
                report_failure(&client, &UpdateFailure::new(&version, message, false)).await;
            });
        }
    }

    pub fn heard_from_hub(&self) {
        record_connection(self.heartbeats.heard(awake_for()));
    }

    pub async fn advertise(&self) {}

    pub async fn capabilities_may_have_changed(&self) {
        std::future::pending().await
    }

    pub async fn ready_to_restart(&self) {
        std::future::pending().await
    }

    pub fn replacement(&self) -> Option<Replacement> {
        None
    }

    pub fn usage_reports(&self) -> UsageReports {
        UsageReports
    }

    pub async fn shut_down(&self) {
        if let Some(reports) = &self.failure_reports {
            reports.abort();
        }
    }
}

pub struct UsageReports;

impl UsageReports {
    pub async fn complete(&mut self, usage: SystemUsage) -> CoreRequest {
        CoreRequest::ReportUsage {
            usage,
            ready_to_measure_disk: false,
            tailscale_node: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connection_is_steady_only_once_its_own_heartbeats_span_two_minutes() {
        let heard = |heartbeats: &Heartbeats, seconds: &[u64]| {
            seconds
                .iter()
                .map(|now| heartbeats.heard(Duration::from_secs(*now)))
                .next_back()
        };
        let session = Heartbeats::default();

        assert_eq!(heard(&session, &[1_000]), Some(CONNECTED));
        assert_eq!(heard(&session, &[1_015, 1_119]), Some(CONNECTED));
        assert_eq!(heard(&session, &[1_120]), Some(CONNECTED_STEADILY));
        assert_eq!(
            heard(&Heartbeats::default(), &[1_121, 1_136]),
            Some(CONNECTED)
        );
    }
}
