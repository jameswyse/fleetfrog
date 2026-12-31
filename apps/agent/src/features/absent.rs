use std::sync::Arc;

use serde_json::{Value, json};

use crate::config::AgentConfig;
use crate::core_protocol::{CoreRequest, MachineInfo, SystemUsage};
use crate::hub::rpc::HubClient;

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

    pub fn begin(&self, _client: &Arc<HubClient>, _info: &MachineInfo) -> (Arc<Session>, Value) {
        let capabilities = json!({
            "allowedTiers": [],
            "policyReadable": true,
            "updatesItself": false,
            "reportsLiveUsage": true,
        });

        (Arc::new(Session), capabilities)
    }

    pub fn lost_hub(&self) {
        crate::windows_service::record_connected(false);
    }

    pub async fn stop(&self) {}
}

pub struct Session;

impl Session {
    pub async fn handle(self: &Arc<Self>, _command: Value) {}

    pub fn heard_from_hub(&self) {
        crate::windows_service::record_connected(true);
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

    pub async fn shut_down(&self) {}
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
