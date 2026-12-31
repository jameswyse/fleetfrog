use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::settings::{IconStyle, Topic};
use crate::protocol::{MenuBarAccount, MenuBarReset};
use crate::time::Utc;
use crate::version::AGENT_VERSION;

pub const LIMIT_TOOLS: [&str; 4] = ["codex", "claude-code", "grok-build", "antigravity"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub visible: bool,
    #[serde(default)]
    pub management: bool,
    pub icon: IconStyle,
    pub hub: HubState,
    pub activity: Option<String>,
    pub machine: Machine,
    pub limits: Vec<MenuBarAccount>,
    pub refreshing: bool,
    pub shown_limits: Vec<String>,
    pub alerts: Option<Vec<Alert>>,
    pub resets: Vec<Reset>,
    pub notifies_about: BTreeSet<Topic>,
    pub unseen_alert: bool,
    pub dashboard: Option<String>,
    pub hub_name: String,
    pub agent_process: u32,
    #[serde(default)]
    pub linked_machines: Option<Vec<String>>,
}

impl Snapshot {
    pub fn is_unreachable(&self) -> bool {
        matches!(
            self.hub,
            HubState::Unreachable { .. } | HubState::NotRunning
        )
    }

    pub fn choices_of_limits(&self) -> Vec<&'static str> {
        LIMIT_TOOLS
            .into_iter()
            .filter(|tool| {
                self.shown_limits.iter().any(|shown| shown == tool)
                    || self.limits.iter().any(|account| account.tool == *tool)
            })
            .collect()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Alert {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub address: Option<String>,
    pub notify: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reset {
    pub reset: MenuBarReset,
    pub notify: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum HubState {
    NotRunning,
    Connecting,
    Connected,
    Unreachable {
        last_heard: Option<Utc>,
        for_long: bool,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Machine {
    pub name: String,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
    pub disk: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Build {
    pub version: String,
    pub application: PathBuf,
}

impl Build {
    pub fn of(application: &Path) -> Self {
        Self {
            version: AGENT_VERSION.into(),
            application: application
                .canonicalize()
                .unwrap_or_else(|_| application.into()),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Started(Build),
    Opened,
    OpenedLimits,
    Closed,
    Refresh,
    ReloadSettings,
    ChoseVisible(bool),
    ChoseManagement(bool),
    ChoseIcon(IconStyle),
    ChoseNotifications(Topic, bool),
    ChoseLimit { tool: String, shown: bool },
    Notified(Topic, Vec<String>),
    OpenedAlerts(Vec<String>),
    ShowedLinks(bool),
}
