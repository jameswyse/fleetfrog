use std::env;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::time::{Instant, timeout_at};
use url::Url;

use super::{
    LOCAL_NETWORK_HELP, PairingInvite, stays_on_this_computer, suggest_local_network_access,
    while_macos_asks,
};
use crate::browser_approval::{self, Answer, challenge_for, nonce, open_browser};
use crate::hub::{origin, tls};
use crate::time::Utc;
use crate::{http, machine};

const LIFETIME: Duration = Duration::from_secs(600);
const LONGEST_NAME: usize = 64;
const MAC_APP: &str = "mac-app";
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

const ADD_MACHINE: &str = "In the dashboard, open Fleet, choose Add machine and create a pairing code. Then run the command it shows on this machine.";

impl ApprovalError {
    pub fn describe(&self, address: &str) -> String {
        match self {
            ApprovalError::InvalidAddress => "Give the address you open FleetFrog at, such as https://hub.example.com, or a pairing string from the dashboard.".into(),
            ApprovalError::NoBrowser => format!("There's no browser here to approve this machine in. {ADD_MACHINE}"),
            ApprovalError::NotEncrypted => format!("{address} isn't encrypted, so another computer could pose as your hub. Use its https address or a pairing code, or add --insecure if something else encrypts the connection, such as Tailscale."),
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
    post_quantum_fingerprint: Option<String>,
}

struct Reply {
    status: u16,
    location: Option<String>,
    hub: Option<String>,
    body: Vec<u8>,
}

pub struct ApprovalRequest {
    hub: Hub,
    mac_app: bool,
    listener: TcpListener,
    verifier: String,
    state: String,
    link: Url,
    deadline: Instant,
}

pub struct Hub {
    url: Url,
    origin: String,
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
        };

        if hub.url.scheme() == "http" && !stays_on_this_computer(&hub.url) && !insecure {
            return Err(ApprovalError::NotEncrypted);
        }

        check_support(hub.send("GET", b"").await?)?;

        Ok(hub)
    }

    pub async fn approve(self) -> Result<PairingInvite, ApprovalError> {
        let request = self
            .request_approval(cfg!(windows).then_some("windows"))
            .await?;

        if !open_browser(request.link()) {
            return Err(ApprovalError::NoBrowser);
        }

        eprintln!(
            "Approve this machine in your browser. If it didn't open, open this link on this machine.\n{}\nNo browser here? {ADD_MACHINE}",
            request.link()
        );
        request.wait().await
    }

    pub async fn request_approval(
        self,
        platform: Option<&str>,
    ) -> Result<ApprovalRequest, ApprovalError> {
        let unavailable = |error: std::io::Error| ApprovalError::Unreachable(error.to_string());
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(unavailable)?;
        let port = listener.local_addr().map_err(unavailable)?.port();
        let (verifier, state) = (nonce(), nonce());
        let expires = Utc::now().millis() + LIFETIME.as_millis() as i64;
        let name = request_name([
            machine::read_pretty_name().await.unwrap_or_default(),
            machine::hostname(),
        ]);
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

        if let Some(platform) = platform {
            link.query_pairs_mut().append_pair("platform", platform);
        }

        Ok(ApprovalRequest {
            hub: self,
            mac_app: platform == Some(MAC_APP),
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
        let exchange = exchange_body(&code, &self.verifier, self.mac_app);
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
            post_quantum_fingerprint: offer.post_quantum_fingerprint,
        })
    }
}

fn exchange_body(code: &str, verifier: &str, mac_app: bool) -> String {
    let mut body = json!({"code": code, "verifier": verifier});
    if mac_app {
        body["platform"] = json!(MAC_APP);
    }
    body.to_string()
}

impl Hub {
    async fn send(&self, method: &str, body: &[u8]) -> Result<Reply, ApprovalError> {
        let mut url = self.url.clone();
        url.set_path("/pair/browser");

        let tls = (url.scheme() == "https")
            .then(|| tls::client_config(None))
            .transpose()
            .map_err(ApprovalError::Unreachable)?;
        let headers = [
            ("Accept", "application/json, text/html"),
            ("Content-Type", "application/json"),
        ];
        let mut reader =
            while_macos_asks(async || http::send(&url, tls.clone(), method, &headers, body).await)
                .await
                .map_err(ApprovalError::Unreachable)?;
        let reply = async {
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
        && (cfg!(any(target_os = "macos", windows)) || set("DISPLAY") || set("WAYLAND_DISPLAY"))
}

fn request_name(names: [String; 2]) -> String {
    names
        .iter()
        .map(|name| plain_name(name))
        .find(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "This machine".into())
}

fn plain_name(name: &str) -> String {
    let mut length = 0;
    let shown = name.chars().filter(|&character| {
        !character.is_control()
            && !matches!(character, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    });

    shown
        .take_while(|character| {
            length += character.len_utf16();
            length <= LONGEST_NAME
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn mac_request() -> ApprovalRequest {
        let origin = "https://pond.example".to_string();
        Hub {
            url: Url::parse(&origin).unwrap(),
            origin,
        }
        .request_approval(Some("mac-app"))
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn only_the_app_confirms_the_mac_approval_during_exchange() {
        let request = mac_request().await;
        let body = |app| {
            serde_json::from_str::<Value>(&exchange_body("code", &request.verifier, app)).unwrap()
        };
        assert_eq!(body(request.mac_app)["platform"], "mac-app");
        assert_eq!(
            body(false),
            json!({"code": "code", "verifier": request.verifier})
        );
    }

    #[tokio::test]
    async fn the_mac_app_can_reopen_the_same_request_and_cancel_it() {
        let request = mac_request().await;
        let link = request.link().clone();
        let address = request.listener.local_addr().unwrap();
        assert!(address.ip().is_loopback());
        assert!(
            link.query_pairs()
                .any(|(key, value)| key == "platform" && value == "mac-app")
        );
        assert!(!link.as_str().contains(&request.verifier));

        tokio::time::pause();
        assert!(
            tokio::time::timeout(Duration::from_secs(1), request.wait())
                .await
                .is_err()
        );
        tokio::time::resume();
        let deadline = std::time::Instant::now() + Duration::from_secs(1);
        loop {
            match TcpListener::bind(address).await {
                Ok(_) => break,
                Err(error)
                    if error.kind() == std::io::ErrorKind::AddrInUse
                        && std::time::Instant::now() < deadline =>
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(error) => panic!("{error}"),
            }
        }
    }

    #[tokio::test]
    async fn reopening_a_mac_request_does_not_extend_its_ten_minutes() {
        let request = mac_request().await;
        let link = request.link().clone();
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(599)).await;
        assert_eq!(request.link(), &link);
        let result = tokio::time::timeout(Duration::from_secs(2), request.wait()).await;
        assert!(matches!(result, Ok(Err(ApprovalError::Expired))));
    }

    fn reply(status: u16, hub: Option<&str>, body: &str) -> Reply {
        Reply {
            status,
            location: None,
            hub: hub.map(String::from),
            body: body.into(),
        }
    }

    #[test]
    fn reads_both_certificate_fingerprints_from_an_approval() {
        let fingerprints = |offer: &str| {
            let offer: Offer = serde_json::from_str(offer).unwrap();

            (
                offer.certificate_fingerprint,
                offer.post_quantum_fingerprint,
            )
        };

        assert_eq!(
            fingerprints(
                r#"{"code":"c0de","endpoint":{"_tag":"Url","url":"wss://hub.example"},"certificateFingerprint":"AB:CD","postQuantumFingerprint":"12:34"}"#
            ),
            (Some("AB:CD".into()), Some("12:34".into()))
        );
        assert_eq!(
            fingerprints(
                r#"{"code":"c0de","endpoint":{"_tag":"Url","url":"wss://hub.example"},"certificateFingerprint":"AB:CD"}"#
            ),
            (Some("AB:CD".into()), None)
        );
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
    fn a_request_names_the_machine_in_text_the_hub_accepts() {
        assert_eq!(plain_name("Ada's studio 🐸"), "Ada's studio 🐸");
        assert_eq!(plain_name("lap\u{202e}top\n\u{2066}"), "laptop");
        assert_eq!(plain_name(&"a".repeat(65)), "a".repeat(64));
        assert_eq!(plain_name(&"🐸".repeat(40)), "🐸".repeat(32));
        assert_eq!(
            request_name(["\u{202e} ".into(), "laptop".into()]),
            "laptop"
        );
        assert_eq!(request_name([String::new(), String::new()]), "This machine");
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
