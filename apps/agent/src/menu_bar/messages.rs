use serde::{Deserialize, Serialize};

use super::settings::IconStyle;
use crate::protocol::MenuBarAccount;
use crate::time::Utc;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub visible: bool,
    pub icon: IconStyle,
    pub hub: HubState,
    pub activity: Option<String>,
    pub machine: Machine,
    pub limits: Vec<MenuBarAccount>,
    pub alerts: Vec<Alert>,
    pub unseen_alert: bool,
    pub dashboard: Option<String>,
    pub hub_name: String,
    pub agent_process: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Alert {
    pub title: String,
    pub detail: String,
    pub address: Option<String>,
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

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    Started,
    Opened,
    Closed,
    ChoseVisible(bool),
    ChoseIcon(IconStyle),
}
