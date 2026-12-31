use std::cmp::Ordering;

use serde_json::Value;
use url::Url;

use super::signature::RELEASE_KEYS;
use crate::config::AgentConfig;
use crate::core_protocol::CoreRequest;
use crate::http::{self, GetError};
use crate::hub::rpc::HubClient;
use crate::version::AGENT_VERSION;

/// Whether a newer release can replace this binary. The release and Windows agent workflows build
/// with `FLEETFROG_RELEASE=1`, and `build.rs` turns that into this cfg.
pub const UPDATES_ITSELF: bool = cfg!(fleetfrog_release);

pub const BUILT_FROM_SOURCE: &str = "This agent was built from source, so it can't update itself. Update it with Git and build it again.";

const RELEASES: &str = "https://github.com/jameswyse/fleetfrog/releases/download";

const ED25519_SIGNATURE: &str = "SHA256SUMS.sig";
const ML_DSA_SIGNATURE: &str = "SHA256SUMS.ml-dsa-87.sig";

/// A version's first three numbers, or zeros when it doesn't start with them.
fn version_numbers(version: &str) -> [u64; 3] {
    let digits = |part: &str| -> Option<u64> {
        part.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let mut parts = version.splitn(3, '.');
    let major = parts.next().and_then(digits);
    let minor = parts.next().and_then(digits);
    // The last number may be followed by a pre-release or build suffix.
    let patch = parts.next().and_then(|part| {
        digits(
            &part[..part
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(part.len())],
        )
    });

    match (major, minor, patch) {
        (Some(major), Some(minor), Some(patch)) => [major, minor, patch],
        _ => [0; 3],
    }
}

/// Whether `version` is a plain release number such as `0.2.0`, as every FleetFrog release is.
fn is_release_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();

    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Orders versions such as `0.1.10` and `0.2.0` by their numbers, as the protocol package's
/// `compareVersions` does, ignoring any pre-release suffix.
pub fn compare_versions(left: &str, right: &str) -> Ordering {
    version_numbers(left).cmp(&version_numbers(right))
}

/// The release asset built for this machine, as the release workflow names it.
fn asset_name() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Some("fleetfrog-linux-x86_64"),
        ("linux", "aarch64") => Some("fleetfrog-linux-aarch64"),
        ("macos", "aarch64") => Some("fleetfrog-macos-aarch64"),
        ("windows", "x86_64") => Some("fleetfrog-windows-x86_64.exe"),
        ("windows", "aarch64") => Some("fleetfrog-windows-aarch64.exe"),
        _ => None,
    }
}

pub fn newer_release_asset(version: &str) -> Result<&'static str, String> {
    if !UPDATES_ITSELF {
        return Err(BUILT_FROM_SOURCE.into());
    }

    // The version becomes part of the download's address, so anything but a release number could
    // point it at another repository's files.
    if !is_release_version(version) {
        return Err(format!("\"{version}\" isn't a FleetFrog release version."));
    }

    if compare_versions(version, AGENT_VERSION) != Ordering::Greater {
        return Err(format!(
            "The agent runs {AGENT_VERSION}, so it won't install {version}, which isn't newer."
        ));
    }

    asset_name().ok_or_else(|| {
        format!(
            "There is no FleetFrog agent build for {} on {}.",
            std::env::consts::OS,
            std::env::consts::ARCH
        )
    })
}

/// The checksum `SHA256SUMS` lists for `asset`, in `sha256sum`'s format.
fn listed_checksum<'a>(sums: &'a str, asset: &str) -> Option<&'a str> {
    sums.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        let checksum = fields.next()?;
        // `sha256sum --binary` marks each name with an asterisk.
        let name = fields.next()?.trim_start_matches('*');

        (name == asset).then_some(checksum)
    })
}

async fn download(version: &str, name: &str) -> Result<Vec<u8>, String> {
    let url = Url::parse(&format!("{RELEASES}/v{version}/{name}"))
        .map_err(|error| format!("Could not form the address of {name}: {error}"))?;

    http::get(&url).await.map_err(|error| match error {
        GetError::Status(404) if name == "SHA256SUMS" => {
            format!("There is no FleetFrog {version} release on GitHub.")
        }
        GetError::Status(404) if [ED25519_SIGNATURE, ML_DSA_SIGNATURE].contains(&name) => format!(
            "FleetFrog {version} has no {name}, so the release's signature didn't check out and it wasn't installed."
        ),
        GetError::Status(404) => format!("FleetFrog {version} has no {name} to download."),
        error => format!("Could not download {name} for FleetFrog {version}: {error}."),
    })
}

pub async fn released_file(version: &str, name: &str) -> Result<Vec<u8>, String> {
    let sums = download(version, "SHA256SUMS").await?;
    let ed25519 = download(version, ED25519_SIGNATURE).await?;
    let ml_dsa = match RELEASE_KEYS.ml_dsa_87 {
        Some(_) => Some(download(version, ML_DSA_SIGNATURE).await?),
        None => None,
    };

    RELEASE_KEYS
        .verify(&sums, &ed25519, ml_dsa.as_deref())
        .map_err(|reason| {
            format!(
                "The release's signature didn't check out ({reason}), so FleetFrog {version} wasn't installed."
            )
        })?;

    let checksum = listed_checksum(&String::from_utf8_lossy(&sums), name)
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| format!("FleetFrog {version} lists no checksum for {name}."))?;
    let file = download(version, name).await?;

    if crate::sha256_hex(&file) != checksum {
        return Err(format!(
            "The download of {name} doesn't match the checksum FleetFrog {version} lists, so it wasn't installed."
        ));
    }

    Ok(file)
}

pub enum TargetError {
    Unreachable(String),
    MachineRemoved,
    Failed(String),
}

pub(crate) fn release_version(value: &Value) -> Option<&str> {
    value
        .get("version")
        .and_then(Value::as_str)
        .filter(|version| is_release_version(version))
}

/// The version the hub wants its agents to run: its own. Asked on a connection of its own, which
/// never sends `Connect`, so it works beside a running agent.
pub async fn target_version(config: &AgentConfig) -> Result<String, TargetError> {
    let client = HubClient::connect(config)
        .await
        .map_err(TargetError::Unreachable)?;
    let answer = client.call(CoreRequest::TargetVersion(())).await;

    client.close().await;

    match answer {
        Ok(value) => release_version(&value).map(String::from).ok_or_else(|| {
            TargetError::Failed(format!(
                "The hub answered without a release version: {value}"
            ))
        }),
        Err(error) if error.is_tagged("Unauthorised") => Err(TargetError::MachineRemoved),
        Err(error) => Err(TargetError::Failed(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_versions_by_their_numbers() {
        assert_eq!(compare_versions("0.1.10", "0.2.0"), Ordering::Less);
        assert_eq!(compare_versions("0.10.0", "0.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("1.2.3", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.3-beta.1", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_versions("unknown", "0.0.1"), Ordering::Less);
    }

    #[test]
    fn accepts_only_release_numbers_as_versions_to_download() {
        assert!(is_release_version("0.2.0"));
        assert!(is_release_version("10.0.12"));
        assert!(!is_release_version(
            "9.9.9/../../../other/repo/releases/download/v1"
        ));
        assert!(!is_release_version("0.2.0-beta.1"));
        assert!(!is_release_version("0.2"));
        assert!(!is_release_version("0..2"));
    }

    #[test]
    fn finds_an_assets_checksum() {
        let sums = "e0fb  fleetfrog-linux-aarch64\nbe1a  fleetfrog-linux-x86_64\n28a3 *fleetfrog-macos-aarch64\n";

        assert_eq!(
            listed_checksum(sums, "fleetfrog-linux-x86_64"),
            Some("be1a")
        );
        assert_eq!(
            listed_checksum(sums, "fleetfrog-macos-aarch64"),
            Some("28a3")
        );
        assert_eq!(listed_checksum(sums, "fleetfrog-linux"), None);
    }
}
