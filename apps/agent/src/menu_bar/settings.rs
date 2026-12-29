use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::config::{config_directory, read_optional};
use crate::files::replace_private;
use crate::{log, paths};

const MOST_REMEMBERED: usize = 200;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum IconStyle {
    #[default]
    Colour,
    Mono,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Settings {
    pub visible: bool,
    pub icon: IconStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dashboard: Option<Dashboard>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub seen_alerts: Vec<String>,
    pub notifications: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notified_alerts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub shown_limits: BTreeSet<String>,
}

impl Settings {
    pub fn runs(&self) -> bool {
        self.visible || self.notifications
    }

    pub fn show_limit(&mut self, tool: String, shown: bool) {
        if shown {
            self.shown_limits.insert(tool);
        } else {
            self.shown_limits.remove(&tool);
        }
    }

    pub fn turn_notifications(&mut self, on: bool) {
        self.notifications = on;
        self.notified_alerts = None;
    }

    pub fn record_notified(&mut self, alerts: Vec<String>, active: &BTreeSet<String>) {
        if let Some(notified) = &mut self.notified_alerts {
            notified.extend(alerts);

            let mut excess = notified.len().saturating_sub(MOST_REMEMBERED);

            notified.retain(|alert| {
                let forget = excess > 0 && !active.contains(alert);

                excess -= usize::from(forget);
                !forget
            });
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Dashboard {
    pub hub: String,
    pub address: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            visible: true,
            icon: IconStyle::default(),
            dashboard: None,
            seen_alerts: Vec::new(),
            notifications: false,
            notified_alerts: None,
            shown_limits: BTreeSet::new(),
        }
    }
}

fn file() -> String {
    paths::join(&config_directory(), "menu-bar.json")
}

pub fn load() -> Settings {
    match read_optional(&file()) {
        Ok(None) => Settings::default(),
        Ok(Some(text)) => serde_json::from_str(&text).unwrap_or_default(),
        Err(error) => {
            log::warning("Could not read the menu bar settings", error.message);
            Settings::default()
        }
    }
}

pub fn change(change: impl FnOnce(&mut Settings)) -> std::io::Result<Settings> {
    let saved = load();
    let mut next = saved.clone();

    change(&mut next);

    if next != saved {
        let json = serde_json::to_string(&next)?;

        replace_private(&file(), format!("{json}\n").as_bytes())?;
    }

    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_the_first_menu_bar_keep_their_choices_and_start_with_the_rest_off() {
        let settings: Settings = serde_json::from_str(
            r#"{"visible":false,"icon":"mono","dashboard":{"hub":"hub.example.test","address":"https://frogs.example.test"},"seen_alerts":["cedar"]}"#,
        )
        .unwrap();

        assert!(!settings.visible);
        assert_eq!(settings.icon, IconStyle::Mono);
        assert_eq!(settings.seen_alerts, ["cedar"]);
        assert!(!settings.notifications);
        assert!(settings.shown_limits.is_empty());
    }

    #[test]
    fn only_alerts_that_have_ended_are_forgotten() {
        let ids = |ids: std::ops::Range<usize>| ids.map(|id| id.to_string());
        let active: BTreeSet<_> = ids(0..150).collect();
        let mut settings = Settings {
            notified_alerts: Some(ids(0..150).collect()),
            ..Settings::default()
        };

        settings.record_notified(ids(150..300).collect(), &active);

        let kept: Vec<_> = ids(0..150).chain(ids(250..300)).collect();

        assert_eq!(settings.notified_alerts, Some(kept));
    }
}
