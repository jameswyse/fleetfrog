//! Asking the hub to approve this machine in the browser, in place of a pasted pairing string.

use std::env;
use std::net::IpAddr;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::time::{Instant, timeout_at};
use url::Url;

use super::{LOCAL_NETWORK_HELP, PairingInvite, suggest_local_network_access, while_macos_asks};
use crate::browser_approval::{self, Answer, challenge_for, nonce};
use crate::client::connection::origin;
use crate::hub::tls;
use crate::time::Utc;
use crate::{http, machine};

const LIFETIME: Duration = Duration::from_secs(600);
const HUB_HEADER: &str = "x-fleetfrog-hub";
const STAY_ON_THE_PAGE: &str =
    "HTTP/1.1 204 No Content\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";

#[derive(Debug, PartialEq)]
pub enum ApprovalError {
    InvalidAddress,
    NoBrowser,
    NotEncrypted,
    Unreachable(String),
    NotAHub,
    HubStarting,
    HubTooOld,
    Redirected(String),
    Declined,
    Expired,
    Refused,
}

pub const ADD_MACHINE: &str = "In the dashboard, open Fleet, choose Add machine and create a pairing code. Then run the command it shows on this machine.";

impl ApprovalError {
    pub fn describe(&self, address: &str) -> String {
        match self {
            ApprovalError::InvalidAddress => "Give the address you open FleetFrog at, such as https://hub.example.com, or a pairing string from the dashboard.".into(),
            ApprovalError::NoBrowser => format!("There's no browser here to approve this machine in. {ADD_MACHINE}"),
            ApprovalError::NotEncrypted => format!("{address} isn't on a private network, and its connection isn't encrypted. Use its https address. Pass --insecure only if something else encrypts the connection."),
            ApprovalError::Unreachable(message) => {
                let hint = if suggest_local_network_access(message) {
                    format!("\n{LOCAL_NETWORK_HELP}")
                } else {
                    String::new()
                };

                format!("Could not reach the hub at {address}: {message}{hint}")
            }
            ApprovalError::NotAHub => format!("There's no FleetFrog hub at {address}. Check the address."),
            ApprovalError::HubStarting => "The hub is starting. Try again in a minute.".into(),
            ApprovalError::HubTooOld => format!("This hub is too old to approve a machine in the browser. {ADD_MACHINE}"),
            ApprovalError::Redirected(site) => format!("{address} redirects to {site}. If that's your hub, use that address. If it's a sign-in page, let /pair/browser through it."),
            ApprovalError::Declined => "The request was declined. Nothing was added.".into(),
            ApprovalError::Expired => "Nobody approved this machine within 10 minutes. Run the command again.".into(),
            ApprovalError::Refused => "The hub didn't accept the approval. Run the command again.".into(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Endpoint {
    Url { url: String },
    Tailnet { url: String },
    DashboardHost { scheme: String, port: u16 },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    code: String,
    endpoint: Endpoint,
    certificate_fingerprint: Option<String>,
}

struct Reply {
    status: u16,
    location: Option<String>,
    hub: Option<String>,
    body: Vec<u8>,
}

/// A request waiting for someone to answer it in the browser. Dropping it cancels it.
pub struct ApprovalRequest {
    hub: Hub,
    listener: TcpListener,
    verifier: String,
    state: String,
    link: Url,
    deadline: Instant,
}

/// A hub that can approve a machine in the browser.
pub struct Hub {
    url: Url,
    origin: String,
    insecure: bool,
}

impl Hub {
    pub async fn check(address: &str, insecure: bool) -> Result<Hub, ApprovalError> {
        let origin = origin(address).map_err(|_| ApprovalError::InvalidAddress)?;

        if !has_browser() {
            return Err(ApprovalError::NoBrowser);
        }

        let hub = Hub {
            url: Url::parse(&origin).map_err(|_| ApprovalError::InvalidAddress)?,
            origin,
            insecure,
        };

        check_support(hub.send("GET", b"").await?)?;

        Ok(hub)
    }

    /// Starts a request, which expires in ten minutes.
    pub async fn request_approval(self) -> Result<ApprovalRequest, ApprovalError> {
        let unavailable = |error: std::io::Error| ApprovalError::Unreachable(error.to_string());
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(unavailable)?;
        let port = listener.local_addr().map_err(unavailable)?.port();
        let (verifier, state) = (nonce(), nonce());
        let expires = Utc::now().millis() + LIFETIME.as_millis() as i64;
        let name = machine::read_pretty_name()
            .await
            .unwrap_or_else(machine::hostname);
        let mut link = self.url.clone();

        link.set_path("/fleet/connect");
        link.query_pairs_mut().extend_pairs([
            ("name", name.as_str()),
            ("hub", self.origin.as_str()),
            ("port", &port.to_string()),
            ("challenge", &challenge_for(&verifier)),
            ("state", &state),
            ("expires", &expires.to_string()),
        ]);

        Ok(ApprovalRequest {
            hub: self,
            listener,
            verifier,
            state,
            link,
            deadline: Instant::now() + LIFETIME,
        })
    }
}

impl ApprovalRequest {
    pub fn link(&self) -> &Url {
        &self.link
    }

    pub async fn wait(self) -> Result<PairingInvite, ApprovalError> {
        let answer = browser_approval::answer(
            self.listener,
            &self.hub.origin,
            &self.state,
            STAY_ON_THE_PAGE,
        );
        let code = match timeout_at(self.deadline, answer).await {
            Err(_) => return Err(ApprovalError::Expired),
            Ok(Err(error)) => return Err(ApprovalError::Unreachable(error.to_string())),
            Ok(Ok(Answer::Declined)) => return Err(ApprovalError::Declined),
            Ok(Ok(Answer::Approved { code })) => code,
        };
        let exchange = json!({"code": code, "verifier": self.verifier}).to_string();
        let reply = self.hub.send("POST", exchange.as_bytes()).await?;

        if reply.status != 200 {
            return Err(ApprovalError::Refused);
        }

        let offer: Offer =
            serde_json::from_slice(&reply.body).map_err(|_| ApprovalError::Refused)?;

        Ok(PairingInvite {
            agent_url: agent_url(offer.endpoint, &self.hub.url),
            code: offer.code,
            certificate_fingerprint: offer.certificate_fingerprint,
        })
    }
}

impl Hub {
    async fn send(&self, method: &str, body: &[u8]) -> Result<Reply, ApprovalError> {
        let mut url = self.url.clone();
        url.set_path("/pair/browser");

        let stream: http::Stream = if url.scheme() == "https" {
            let config = tls::client_config(None).map_err(ApprovalError::Unreachable)?;

            while_macos_asks(async || http::open_stream(&url, Some(config.clone())).await)
                .await
                .map_err(ApprovalError::Unreachable)?
        } else {
            let tcp = while_macos_asks(async || http::connect(&url).await)
                .await
                .map_err(ApprovalError::Unreachable)?;
            let reached = tcp
                .peer_addr()
                .map_err(|error| ApprovalError::Unreachable(error.to_string()))?;

            if !self.insecure && !is_private(reached.ip()) {
                return Err(ApprovalError::NotEncrypted);
            }

            Box::pin(tcp)
        };
        let reply = async {
            let headers = [
                ("Accept", "application/json, text/html"),
                ("Content-Type", "application/json"),
            ];
            let mut reader = http::send_over(stream, &url, method, &headers, body).await?;
            let head = http::read_head(&mut reader).await?;
            let header = |name| head.header(name).map(String::from);

            Ok(Reply {
                status: head.status,
                location: header("location"),
                hub: header(HUB_HEADER),
                body: http::read_body(&mut reader, &head).await?,
            })
        };

        reply.await.map_err(ApprovalError::Unreachable)
    }
}

fn check_support(reply: Reply) -> Result<(), ApprovalError> {
    if (300..400).contains(&reply.status) {
        let address = reply.location.unwrap_or_default();
        let site = Url::parse(&address).map(|url| url.origin().ascii_serialization());

        return Err(ApprovalError::Redirected(site.unwrap_or(address)));
    }

    if reply.hub.as_deref() == Some("starting") {
        return Err(ApprovalError::HubStarting);
    }

    if !matches!(reply.status, 200 | 404) {
        return Err(ApprovalError::Unreachable(format!(
            "The server answered with status {}",
            reply.status
        )));
    }

    if serde_json::from_slice::<Value>(&reply.body).is_ok_and(|body| body["version"] == 1) {
        return Ok(());
    }

    let page = String::from_utf8_lossy(&reply.body);

    Err(if reply.hub.is_some() || page.contains("FleetFrog") {
        ApprovalError::HubTooOld
    } else {
        ApprovalError::NotAHub
    })
}

fn agent_url(endpoint: Endpoint, hub: &Url) -> String {
    match endpoint {
        Endpoint::Url { url } | Endpoint::Tailnet { url } => url,
        Endpoint::DashboardHost { scheme, port } => {
            format!("{scheme}://{}:{port}", hub.host_str().unwrap_or(""))
        }
    }
}

fn has_browser() -> bool {
    let set = |name| env::var_os(name).is_some_and(|value| !value.is_empty());

    !set("SSH_CONNECTION")
        && !set("SSH_TTY")
        && (cfg!(target_os = "macos") || set("DISPLAY") || set("WAYLAND_DISPLAY"))
}

fn is_private(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(ip) => {
            let [first, second, ..] = ip.octets();
            let is_tailscale = first == 100 && (64..128).contains(&second);

            ip.is_loopback() || ip.is_private() || ip.is_link_local() || is_tailscale
        }
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, hub: Option<&str>, body: &str) -> Reply {
        Reply {
            status,
            location: None,
            hub: hub.map(String::from),
            body: body.into(),
        }
    }

    #[test]
    fn tells_a_hub_that_cannot_approve_machines_from_other_answers() {
        let check = |status, hub, body| check_support(reply(status, hub, body));

        assert_eq!(check(200, Some("ready"), r#"{"version":1}"#), Ok(()));
        assert_eq!(
            check(200, Some("ready"), "<title>FleetFrog</title>"),
            Err(ApprovalError::HubTooOld)
        );
        assert_eq!(
            check(200, None, "<title>FleetFrog</title>"),
            Err(ApprovalError::HubTooOld)
        );
        assert_eq!(
            check(200, None, "<title>Router</title>"),
            Err(ApprovalError::NotAHub)
        );
        assert_eq!(
            check(503, Some("starting"), "Starting"),
            Err(ApprovalError::HubStarting)
        );
        assert!(matches!(
            check(421, Some("ready"), ""),
            Err(ApprovalError::Unreachable(_))
        ));
    }

    #[test]
    fn names_only_the_site_a_hub_redirects_to() {
        let redirected = |location: &str| {
            check_support(Reply {
                location: Some(location.into()),
                ..reply(302, None, "")
            })
        };

        assert_eq!(
            redirected("https://login.example.com/start?return=/pair/browser"),
            Err(ApprovalError::Redirected(
                "https://login.example.com".into()
            ))
        );
        assert_eq!(
            redirected("/login"),
            Err(ApprovalError::Redirected("/login".into()))
        );
    }

    #[test]
    fn plain_http_is_only_private_on_local_and_tailscale_addresses() {
        let private = |address: &str| is_private(address.parse().unwrap());

        for address in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.9",
            "192.168.1.20",
            "169.254.7.7",
            "100.64.0.1",
            "100.127.255.254",
            "::1",
            "fd7a:115c:a1e0::1",
            "fe80::1",
            "::ffff:192.168.1.20",
        ] {
            assert!(private(address), "{address}");
        }
        for address in [
            "8.8.8.8",
            "172.32.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "2001:4860:4860::8888",
            "::ffff:8.8.8.8",
        ] {
            assert!(!private(address), "{address}");
        }
    }

    #[test]
    fn agents_connect_to_the_host_the_person_typed_unless_the_hub_names_another() {
        let hub = Url::parse("http://[fd00::1]:7420").unwrap();
        let read = |endpoint: &str| agent_url(serde_json::from_str(endpoint).unwrap(), &hub);

        assert_eq!(
            read(r#"{"_tag":"DashboardHost","scheme":"wss","port":7421}"#),
            "wss://[fd00::1]:7421"
        );
        assert_eq!(
            read(r#"{"_tag":"Url","url":"wss://agents.example.com"}"#),
            "wss://agents.example.com"
        );
    }
}
