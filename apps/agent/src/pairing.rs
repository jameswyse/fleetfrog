//! Redeeming a pairing string with the hub and saving the credentials it returns.

pub mod browser;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::Value;
use url::Url;

use crate::config::{AgentConfig, ConfigUnavailable, ensure_config_writable};
use crate::core_protocol::{CoreRequest, MachineInfo, PairingFailure, Request};
use crate::http::{OpenError, open_stream};
use crate::hub::{hub_endpoint, post_json, post_quantum, tls};
use crate::machine::read_machine_info;

pub const LOCAL_NETWORK_HELP: &str = "On this Mac, open System Settings › Privacy & Security › Local Network and allow fleetfrog. If you're using SSH, check the Mac's screen for a permission request.";

pub fn suggest_local_network_access(message: &str) -> bool {
    cfg!(target_os = "macos")
        && message == std::io::Error::from_raw_os_error(libc::EHOSTUNREACH).to_string()
}

const LOCAL_NETWORK_QUESTION: Duration = Duration::from_secs(45);

async fn while_macos_asks<T>(
    mut attempt: impl AsyncFnMut() -> Result<T, String>,
) -> Result<T, String> {
    let started = Instant::now();

    loop {
        match attempt().await {
            Err(message)
                if suggest_local_network_access(&message)
                    && started.elapsed() < LOCAL_NETWORK_QUESTION =>
            {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            result => return result,
        }
    }
}

pub enum PairError {
    StorageUnavailable,
    Refused(String),
    NotEncrypted { authority: String },
    HubRefused,
    InvalidPairingCode,
    CertificateMismatch,
    ConfigUnavailable(ConfigUnavailable),
    HubUnreachable(String),
}

const WRONG_ADDRESS: &str = "If agents should use another address, set FLEETFROG_AGENT_URL on the hub, then create a new pairing code.";

impl PairError {
    pub fn describe(&self, agent_url: &str) -> String {
        match self {
            PairError::Refused(message) => message.clone(),
            PairError::NotEncrypted { authority } => format!(
                "The hub at {authority} does not use TLS. Pass --insecure only if the network path is already encrypted, such as over Tailscale."
            ),
            PairError::HubRefused => "The hub couldn't pair this machine.".into(),
            PairError::StorageUnavailable => {
                "The hub couldn't access its data. Get a new pairing code and try again.".into()
            }
            PairError::InvalidPairingCode => "The hub rejected the pairing code. Codes work once and expire after 10 minutes. Create a new code in the dashboard and run its command.".into(),
            PairError::CertificateMismatch => format!(
                "The certificate at {agent_url} does not match the pairing string, so nothing was sent.\n{WRONG_ADDRESS}"
            ),
            PairError::ConfigUnavailable(error) => format!(
                "Could not save the pairing to {}: {}",
                error.path, error.message
            ),
            PairError::HubUnreachable(message) => {
                let hint = if suggest_local_network_access(message) {
                    format!("{LOCAL_NETWORK_HELP}\n")
                } else {
                    String::new()
                };

                format!(
                    "Could not reach the hub at {agent_url}: {message}\n{hint}{WRONG_ADDRESS}"
                )
            }
        }
    }
}

const PREFIX: &str = "ffp1_";
const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

pub(crate) fn stays_on_this_computer(url: &Url) -> bool {
    url.host_str()
        .is_some_and(|host| LOOPBACK_HOSTS.contains(&host))
}

/// Everything an agent needs to pair with a hub, packed into one pasteable string.
pub struct PairingInvite {
    pub agent_url: String,
    pub code: String,
    /// SHA-256 fingerprint of the hub's self-signed certificate, absent behind a public one.
    pub certificate_fingerprint: Option<String>,
    pub post_quantum_fingerprint: Option<String>,
}

pub fn decode_pairing_string(value: &str) -> Option<PairingInvite> {
    let engine = base64::engine::GeneralPurpose::new(
        &base64::alphabet::URL_SAFE,
        base64::engine::GeneralPurposeConfig::new()
            .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
    );
    let bytes = engine.decode(value.trim().strip_prefix(PREFIX)?).ok()?;
    let invite: Value = serde_json::from_slice(&bytes).ok()?;
    let text = |key: &str| invite.get(key)?.as_str().map(String::from);

    Some(PairingInvite {
        agent_url: text("agentUrl")?,
        code: text("code")?,
        certificate_fingerprint: match invite.get("certificateFingerprint")? {
            Value::Null => None,
            Value::String(fingerprint) => Some(fingerprint.clone()),
            _ => return None,
        },
        post_quantum_fingerprint: text("postQuantumFingerprint"),
    })
}

/// Fetches the hub's certificate without trusting it, then accepts it only if it matches the
/// fingerprint from the pairing string. Nothing is sent to the hub before that check.
async fn fetch_pinned_certificate(url: &Url, fingerprint: &str) -> Result<String, PairError> {
    let seen = Arc::new(Mutex::new(None));

    while_macos_asks(async || {
        let connecting = open_stream(url, Some(tls::recording_config(seen.clone())));

        match tokio::time::timeout(Duration::from_secs(15), connecting).await {
            Ok(opened) => opened.map_err(String::from),
            Err(_) => Err("Timed out connecting to the hub".into()),
        }
    })
    .await
    .map_err(PairError::HubUnreachable)?;

    let certificate = seen
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| PairError::HubUnreachable("The hub presented no certificate".into()))?;

    if tls::fingerprint(&certificate) == fingerprint {
        Ok(tls::to_pem(&certificate))
    } else {
        Err(PairError::CertificateMismatch)
    }
}

async fn check_post_quantum_certificate(url: &Url, fingerprint: &str) -> Result<(), PairError> {
    match open_stream(url, Some(tls::post_quantum_config(fingerprint))).await {
        Ok(_) => Ok(()),
        Err(OpenError::Handshake(_)) => Err(PairError::CertificateMismatch),
        Err(OpenError::Unreachable(message)) => Err(PairError::HubUnreachable(message)),
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Credentials {
    machine_id: String,
    token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    features: Option<HubFeatures>,
}

pub(crate) fn credentials(exit: &Value) -> Result<Credentials, PairError> {
    if exit.get("_tag").and_then(Value::as_str) != Some("Success") {
        let failure = exit
            .get("cause")
            .and_then(Value::as_array)
            .and_then(|causes| {
                causes.iter().find_map(|cause| {
                    serde_json::from_value::<PairingFailure>(cause.get("error")?.clone()).ok()
                })
            });

        return Err(match failure {
            Some(PairingFailure::InvalidPairingCode) => PairError::InvalidPairingCode,
            Some(PairingFailure::StorageUnavailable) => PairError::StorageUnavailable,
            None => PairError::HubRefused,
        });
    }

    serde_json::from_value(exit["value"].clone())
        .map_err(|_| PairError::Refused("The hub's answer has no credentials.".into()))
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct HubFeatures {
    pub repositories: bool,
    pub sessions: bool,
}

pub struct CheckedInvite {
    invite: PairingInvite,
    url: Url,
    certificate_pem: Option<String>,
}

/// Finds what would stop a pairing without spending the invite's code.
pub async fn check_invite(
    invite: PairingInvite,
    insecure: bool,
) -> Result<CheckedInvite, PairError> {
    let url = Url::parse(&invite.agent_url).ok().filter(|url| matches!(url.scheme(), "ws" | "wss")).ok_or_else(|| {
        PairError::Refused(format!(
            "The pairing string points at \"{}\", which is not a WebSocket address. Check FLEETFROG_AGENT_URL on the hub.",
            invite.agent_url
        ))
    })?;
    let host = url.host_str().unwrap_or("");

    if url.scheme() == "ws" && !stays_on_this_computer(&url) && !insecure {
        let authority = match url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_string(),
        };

        return Err(PairError::NotEncrypted { authority });
    }

    let certificate_pem = match &invite.certificate_fingerprint {
        Some(fingerprint) if url.scheme() == "wss" => {
            let certificate = fetch_pinned_certificate(&url, fingerprint).await?;

            if let Some(post_quantum) = &invite.post_quantum_fingerprint {
                check_post_quantum_certificate(&url, post_quantum).await?;
            }

            Some(certificate)
        }
        _ => None,
    };

    ensure_config_writable().map_err(PairError::ConfigUnavailable)?;

    Ok(CheckedInvite {
        invite,
        url,
        certificate_pem,
    })
}

/// Redeems a checked invite with the hub. Returns the pairing for the caller to save.
pub async fn redeem(
    CheckedInvite {
        invite,
        url,
        certificate_pem,
    }: CheckedInvite,
    repository_details: impl Fn(&mut MachineInfo) -> Vec<String>,
) -> Result<(AgentConfig, Option<HubFeatures>), PairError> {
    let mut info = read_machine_info().await;
    let post_quantum_fingerprint = certificate_pem
        .as_ref()
        .and(invite.post_quantum_fingerprint.as_deref());
    let (status, body) = while_macos_asks(async || {
        post_json(
            &hub_endpoint(&url, "pair"),
            certificate_pem.as_deref(),
            post_quantum_fingerprint,
            || {
                CoreRequest::Pair {
                    code: invite.code.clone(),
                    suggested_roots: repository_details(&mut info),
                    info: info.clone(),
                }
                .message(0)
                .to_string()
            },
        )
        .await
    })
    .await
    .map_err(PairError::HubUnreachable)?;
    let responses = match serde_json::from_str::<Value>(&body) {
        Ok(Value::Array(responses)) => responses,
        Ok(response) => vec![response],
        Err(_) => {
            return Err(PairError::HubUnreachable(format!(
                "The hub answered with status {status}"
            )));
        }
    };
    let exit = responses
        .iter()
        .find(|response| response.get("_tag").and_then(Value::as_str) == Some("Exit"))
        .and_then(|response| response.get("exit"))
        .ok_or_else(|| {
            PairError::HubUnreachable(format!("The hub answered with status {status}"))
        })?;

    let Credentials {
        machine_id,
        token,
        features,
    } = credentials(exit)?;

    if let (Some(pinned), Some(fingerprint)) = (&certificate_pem, post_quantum_fingerprint) {
        post_quantum::learn(pinned, fingerprint);
    }

    Ok((
        AgentConfig {
            agent_url: invite.agent_url,
            machine_id,
            token,
            certificate_pem,
        },
        features,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mac_with_no_route_offers_local_network_help_during_pairing() {
        let message = |code| std::io::Error::from_raw_os_error(code).to_string();
        assert_eq!(
            suggest_local_network_access(&message(libc::EHOSTUNREACH)),
            cfg!(target_os = "macos")
        );
        assert!(!suggest_local_network_access(&message(libc::ECONNREFUSED)));
    }

    #[test]
    fn only_loopback_addresses_stay_on_this_computer() {
        let stays = |address: &str| stays_on_this_computer(&Url::parse(address).unwrap());

        for address in [
            "http://localhost:7420",
            "http://LOCALHOST",
            "http://127.0.0.1:7420",
            "http://127.1",
            "http://[::1]:7420",
        ] {
            assert!(stays(address), "{address}");
        }
        for address in [
            "http://192.168.1.20:7420",
            "http://100.64.0.1",
            "http://0.0.0.0",
            "http://[::]",
            "http://[::ffff:192.168.1.20]",
            "http://localhost@hub.example",
            "http://localhost.hub.example",
            "http://127.0.0.1.hub.example",
        ] {
            assert!(!stays(address), "{address}");
        }
    }

    #[test]
    fn decodes_pairing_strings() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"agentUrl":"wss://192.168.1.10:7421","code":"c0de","certificateFingerprint":"AB:CD:EF"}"#);
        let invite = decode_pairing_string(&format!("  {PREFIX}{payload}\n")).unwrap();

        assert_eq!(invite.agent_url, "wss://192.168.1.10:7421");
        assert_eq!(invite.certificate_fingerprint.as_deref(), Some("AB:CD:EF"));
        assert_eq!(invite.post_quantum_fingerprint, None);
        assert!(decode_pairing_string(&payload).is_none());
        assert!(
            decode_pairing_string(&format!("{PREFIX}{}", &payload[..payload.len() - 4])).is_none()
        );
    }
}
