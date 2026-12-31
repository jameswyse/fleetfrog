use std::collections::BTreeSet;
use std::fs::{File, OpenOptions};
use std::os::unix::fs::OpenOptionsExt;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::config::{config_directory, read_optional};
use crate::files::{create_private_folder, replace_private};
use crate::{log, paths};

static WARNED: AtomicBool = AtomicBool::new(false);
const MOST_REMEMBERED: usize = 200;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum IconStyle {
    #[default]
    Colour,
    Mono,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Topic {
    Alerts,
    Resets,
}

impl Topic {
    pub const ALL: [Self; 2] = [Self::Alerts, Self::Resets];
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
    pub reset_notifications: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notified_resets: Option<Vec<String>>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub shown_limits: BTreeSet<String>,
}

impl Settings {
    pub fn runs(&self) -> bool {
        self.visible || self.notifies()
    }

    pub fn show_limit(&mut self, tool: String, shown: bool) {
        if shown {
            self.shown_limits.insert(tool);
        } else {
            self.shown_limits.remove(&tool);
        }
    }

    pub fn notifies(&self) -> bool {
        self.notifications || self.reset_notifications
    }

    pub fn notifies_about(&self, topic: Topic) -> bool {
        match topic {
            Topic::Alerts => self.notifications,
            Topic::Resets => self.reset_notifications,
        }
    }

    pub fn notified(&self, topic: Topic) -> Option<&Vec<String>> {
        match topic {
            Topic::Alerts => self.notified_alerts.as_ref(),
            Topic::Resets => self.notified_resets.as_ref(),
        }
    }

    pub fn notified_mut(&mut self, topic: Topic) -> &mut Option<Vec<String>> {
        match topic {
            Topic::Alerts => &mut self.notified_alerts,
            Topic::Resets => &mut self.notified_resets,
        }
    }

    pub fn turn_notifications(&mut self, topic: Topic, on: bool) {
        match topic {
            Topic::Alerts => self.notifications = on,
            Topic::Resets => self.reset_notifications = on,
        }

        *self.notified_mut(topic) = None;
    }

    pub fn record_notified(&mut self, topic: Topic, ids: Vec<String>, listed: &BTreeSet<String>) {
        if let Some(notified) = self.notified_mut(topic) {
            notified.extend(ids);

            let mut excess = notified.len().saturating_sub(MOST_REMEMBERED);

            notified.retain(|id| {
                let forget = excess > 0 && !listed.contains(id);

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
            reset_notifications: false,
            notified_resets: None,
            shown_limits: BTreeSet::new(),
        }
    }
}

fn file() -> String {
    paths::join(&config_directory(), "menu-bar.json")
}

pub fn load() -> Settings {
    load_from(&file())
}

fn load_from(file: &str) -> Settings {
    match read_optional(file) {
        Ok(None) => Settings::default(),
        Ok(Some(text)) => serde_json::from_str(&text).unwrap_or_default(),
        Err(error) => {
            if !WARNED.swap(true, Ordering::Relaxed) {
                log::warning("Could not read the menu bar settings", error.message);
            }

            Settings::default()
        }
    }
}

pub fn change(change: impl FnOnce(&mut Settings)) -> std::io::Result<Settings> {
    create_private_folder(&config_directory())?;
    change_in(&file(), change)
}

fn change_in(file: &str, change: impl FnOnce(&mut Settings)) -> std::io::Result<Settings> {
    let _other_changes_wait = lock(file)?;
    let saved = load_from(file);
    let mut next = saved.clone();

    change(&mut next);

    if next != saved {
        let json = serde_json::to_string(&next)?;

        replace_private(file, format!("{json}\n").as_bytes())?;
    }

    Ok(next)
}

fn lock(file: &str) -> std::io::Result<File> {
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(format!("{file}.lock"))?;

    lock.lock()?;
    Ok(lock)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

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
        assert!(!settings.reset_notifications);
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

        settings.record_notified(Topic::Alerts, ids(150..300).collect(), &active);

        let kept: Vec<_> = ids(0..150).chain(ids(250..300)).collect();

        assert_eq!(settings.notified_alerts, Some(kept));
    }

    #[test]
    fn changes_made_at_the_same_time_are_all_saved() {
        let home = Sandbox::new();
        let file = home.path("menu-bar.json");

        std::thread::scope(|scope| {
            for writer in 0..8 {
                let file = &file;

                scope.spawn(move || {
                    for alert in 0..20 {
                        change_in(file, |settings| {
                            settings.seen_alerts.push(format!("{writer}-{alert}"));
                        })
                        .unwrap();
                    }
                });
            }
        });

        assert_eq!(load_from(&file).seen_alerts.len(), 160);
    }
}
