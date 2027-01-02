use serde::{Deserialize, Deserializer, Serialize};

use crate::time::Utc;

pub type Count = u64;

#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum PairingFailure {
    InvalidPairingCode,
    StorageUnavailable,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum GithubCli {
    Available { login: String },
    Unavailable { reason: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct MachineModel {
    pub name: String,
    pub detail: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
pub struct Cpu {
    pub model: String,
    pub cores: Count,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
pub struct Versions {
    pub git: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nodejs: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pnpm: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docker: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub os: String,
    pub model: Option<MachineModel>,
    pub kind: Option<&'static str>,
    pub hypervisor: Option<String>,
    pub architecture: String,
    pub cpu: Cpu,
    pub memory_bytes: u64,
    pub booted_at: Utc,
    pub versions: Versions,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub name: String,
    pub holds_home: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thin_pool: Option<String>,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub purgeable_bytes: u64,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSpeed {
    pub received_bytes_per_second: u64,
    pub sent_bytes_per_second: u64,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LinkType {
    Ethernet,
    Wifi,
    Cellular,
    Virtual,
    Vpn,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkLink {
    #[serde(rename = "type")]
    pub link_type: LinkType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bits_per_second: Option<u64>,
}

impl NetworkLink {
    pub fn of(link_type: LinkType) -> Self {
        Self {
            link_type,
            bits_per_second: None,
        }
    }
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveUsage {
    pub cpu_used_share: Option<f64>,
    pub memory_used_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load_average: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network_speed: Option<NetworkSpeed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_celsius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_used_share: Option<f64>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SystemUsage {
    #[serde(flatten)]
    pub live: LiveUsage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network_link: Option<NetworkLink>,
    pub disks: Vec<Disk>,
    pub sampled_at: Utc,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MachineInfo {
    pub hostname: String,
    pub pretty_name: Option<String>,
    pub platform: &'static str,
    pub home_directory: String,
    pub agent_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_commit: Option<&'static str>,
    pub agent_runtime: &'static str,
    pub github_cli: GithubCli,
    pub system: SystemInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports: Option<Vec<&'static str>>,
}

const SHORTEST_WAIT_SECONDS: u64 = 1;
const LONGEST_WAIT_SECONDS: u64 = 100 * 365 * 24 * 60 * 60;

pub fn waitable(seconds: u64) -> u64 {
    seconds.clamp(SHORTEST_WAIT_SECONDS, LONGEST_WAIT_SECONDS)
}

pub fn optional_wait_seconds<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    Option::deserialize(deserializer).map(|seconds| seconds.map(waitable))
}

#[derive(Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSettings {
    pub schedule: ReportSchedule,
    #[serde(default)]
    pub decompressed_message_limit: Option<usize>,
    #[serde(default)]
    pub post_quantum_fingerprint: Option<String>,
}

#[derive(Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportSchedule {
    #[serde(default, deserialize_with = "optional_wait_seconds")]
    pub live_usage_seconds: Option<u64>,
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum CoreCommand {
    Configure(ConnectionSettings),
    #[serde(other)]
    Other,
}

pub trait Request: Serialize {
    fn message(&self, id: u64) -> serde_json::Value {
        let mut message = serde_json::json!(self);
        message["_tag"] = "Request".into();
        message["id"] = id.into();
        message["headers"] = serde_json::json!([]);
        message
    }

    fn repeats_until_stored(&self) -> bool {
        false
    }
}

impl<T: Request> Request for &T {
    fn repeats_until_stored(&self) -> bool {
        T::repeats_until_stored(self)
    }
}

#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[serde(tag = "tag", content = "payload", rename_all_fields = "camelCase")]
pub enum CoreRequest {
    Pair {
        code: String,
        info: MachineInfo,
        suggested_roots: Vec<String>,
    },
    Connect {
        info: MachineInfo,
        capabilities: serde_json::Value,
    },
    ReportUsage {
        usage: SystemUsage,
        ready_to_measure_disk: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        tailscale_node: Option<String>,
    },
    ReportLiveUsage {
        usage: LiveUsage,
    },
    Heartbeat(()),
    TargetVersion(()),
    ReportUpdateFailure {
        version: String,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        rolled_back: Option<bool>,
    },
}

impl Request for CoreRequest {
    fn repeats_until_stored(&self) -> bool {
        matches!(self, CoreRequest::ReportUpdateFailure { .. })
    }
}
