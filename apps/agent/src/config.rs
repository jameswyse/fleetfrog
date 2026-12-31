use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::files::{check_writable, create_private_folder, make_folder_private, replace_private};
use crate::instance;
use crate::paths;

/// Where the hub is, how to recognise it and how to prove who we are.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub agent_url: String,
    pub machine_id: String,
    pub token: String,
    /// The hub's pinned self-signed certificate, absent when the hub uses a publicly trusted one.
    pub certificate_pem: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ConfigUnavailable {
    pub path: String,
    pub message: String,
}

#[cfg(unix)]
pub fn config_directory() -> String {
    paths::env("FLEETFROG_CONFIG_DIR")
        .map(|path| paths::normalize(&path))
        .unwrap_or_else(|| {
            paths::join(
                &paths::env("XDG_CONFIG_HOME")
                    .unwrap_or_else(|| paths::join(&paths::home(), ".config")),
                &instance::named("fleetfrog"),
            )
        })
}

#[cfg(windows)]
pub fn config_directory() -> String {
    if let Some(places) = crate::windows_service::serving() {
        return places.settings();
    }

    paths::env("FLEETFROG_CONFIG_DIR").unwrap_or_else(|| {
        let settings = paths::env("LOCALAPPDATA")
            .unwrap_or_else(|| format!("{}\\AppData\\Local", paths::home()));

        format!("{settings}\\{}", instance::named("FleetFrog"))
    })
}

pub fn config_path() -> String {
    std::path::Path::new(&config_directory())
        .join("agent.json")
        .to_string_lossy()
        .into_owned()
}

/// Node's description of a file system error, such as `Error: ENOENT: no such file or directory`.
pub fn describe_io(error: &std::io::Error) -> String {
    format!("Error: {error}")
}

/// Whether the text is a UUID as Effect's `Schema.isUUID` accepts one: any version from 1 to 8
/// with the RFC 9562 variant, or the nil or max UUID.
pub fn is_uuid(text: &str) -> bool {
    let bytes = text.as_bytes();
    let shaped = bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        });
    let special = text == "00000000-0000-0000-0000-000000000000"
        || text.eq_ignore_ascii_case("ffffffff-ffff-ffff-ffff-ffffffffffff");

    shaped
        && (special
            || (matches!(bytes[14], b'1'..=b'8')
                && matches!(bytes[19].to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')))
}

/// Reads a file, or None when it doesn't exist. Any other read error is reported.
pub fn read_optional(file: &str) -> Result<Option<String>, ConfigUnavailable> {
    match std::fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ConfigUnavailable {
            path: file.to_string(),
            message: describe_io(&error),
        }),
    }
}

static RUNNING_PAIRING: OnceLock<AgentConfig> = OnceLock::new();

pub fn bind_pairing(config: AgentConfig) -> &'static AgentConfig {
    RUNNING_PAIRING.get_or_init(|| config)
}

pub fn check_pairing() -> Result<(), ConfigUnavailable> {
    if let Some(current) = RUNNING_PAIRING.get()
        && load_agent_config()?.as_ref() != Some(current)
    {
        return Err(ConfigUnavailable {
            path: config_path(),
            message: "The machine's pairing changed.".into(),
        });
    }
    Ok(())
}

/// The saved pairing, or None before the machine is paired.
pub fn load_agent_config() -> Result<Option<AgentConfig>, ConfigUnavailable> {
    load_pairing(&config_path())
}

pub fn load_pairing(file: &str) -> Result<Option<AgentConfig>, ConfigUnavailable> {
    let Some(text) = read_optional(file)? else {
        return Ok(None);
    };

    serde_json::from_str::<AgentConfig>(&text)
        .ok()
        .filter(|config| is_uuid(&config.machine_id))
        .map(Some)
        .ok_or(ConfigUnavailable {
            path: file.to_string(),
            message: "The saved pairing is not valid.".into(),
        })
}

/// Creates the config directory and checks it can be written, before anything depends on it.
pub fn ensure_config_writable() -> Result<(), ConfigUnavailable> {
    let directory = config_directory();
    let unavailable = |error: std::io::Error| ConfigUnavailable {
        path: directory.clone(),
        message: describe_io(&error),
    };

    create_private_folder(&directory)
        .and_then(|()| {
            if cfg!(windows) {
                make_folder_private(&directory)
            } else {
                Ok(())
            }
        })
        .and_then(|()| check_writable(&directory))
        .map_err(unavailable)
}

/// Saves the pairing readable only by the current user, since it holds the agent's token.
pub fn save_agent_config(config: &AgentConfig) -> Result<(), ConfigUnavailable> {
    let directory = config_directory();
    let file = config_path();
    let unavailable = |error: std::io::Error| ConfigUnavailable {
        path: file.clone(),
        message: describe_io(&error),
    };
    create_private_folder(&directory).map_err(unavailable)?;
    // Creating it leaves alone a directory that already exists.
    make_folder_private(&directory).map_err(unavailable)?;
    replace_private(&file, pairing_file(config).as_bytes()).map_err(unavailable)
}

pub fn pairing_file(config: &AgentConfig) -> String {
    let json = serde_json::to_string(config).expect("the pairing encodes as JSON");

    format!("{json}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_uuids() {
        assert!(is_uuid("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("0f8fad5b-d9cb-469f-a165-70867728950"));
        assert!(!is_uuid("0f8fad5bxd9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("0f8fad5b-d9cb-069f-a165-70867728950e"));
        assert!(!is_uuid("0f8fad5b-d9cb-469f-c165-70867728950e"));
        assert!(is_uuid("00000000-0000-0000-0000-000000000000"));
    }
}
