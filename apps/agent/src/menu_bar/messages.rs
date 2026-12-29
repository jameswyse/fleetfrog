use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::settings::{IconStyle, Topic};
use crate::protocol::{MenuBarAccount, MenuBarReset};
use crate::time::Utc;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub visible: bool,
    pub icon: IconStyle,
    pub hub: HubState,
    pub activity: Option<String>,
    pub machine: Machine,
    pub limits: Vec<MenuBarAccount>,
    pub refreshing: bool,
    pub alerts: Option<Vec<Alert>>,
    pub resets: Vec<Reset>,
    pub notifies_about: BTreeSet<Topic>,
    pub unseen_alert: bool,
    pub dashboard: Option<String>,
    pub hub_name: String,
    pub agent_process: u32,
}

impl Snapshot {
    pub fn is_unreachable(&self) -> bool {
        matches!(self.hub, HubState::Unreachable { .. })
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
pub enum Event {
    Started,
    Opened,
    Closed,
    Refresh,
    ChoseVisible(bool),
    ChoseIcon(IconStyle),
    ChoseNotifications(Topic, bool),
    Notified(Topic, Vec<String>),
    OpenedAlerts(Vec<String>),
}
