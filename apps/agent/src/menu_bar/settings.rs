use serde::{Deserialize, Serialize};

use crate::config::{config_directory, read_optional};
use crate::files::replace_private;
use crate::{log, paths};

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
