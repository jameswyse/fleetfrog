//! Talking to the hub with Effect RPC's JSON protocol: WebSocket for a paired agent, and one HTTPS
//! request for pairing. Requests, stream chunks, acknowledgements and pings follow
//! `effect/rpc` as the hub serves it.

pub mod post_quantum;
pub mod rpc;
pub mod tls;

use url::Url;

use crate::http;

pub fn origin(raw: &str) -> Result<String, String> {
    let problem =
        "Give the hub address, such as https://hub.example.com, without a path or credentials.";
    let url = Url::parse(raw).map_err(|_| problem)?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(problem.into());
    }
    Ok(url.origin().ascii_serialization())
}

/// An endpoint below the agent URL, keeping any path prefix a reverse proxy adds. Pairing uses the
/// HTTP scheme that matches the WebSocket one.
pub fn hub_endpoint(agent_url: &Url, endpoint: &str) -> Url {
    let mut base = agent_url.clone();

    if !base.path().ends_with('/') {
        let path = format!("{}/", base.path());

        base.set_path(&path);
    }

    let mut url = base.join(endpoint).unwrap_or(base);

    if endpoint == "pair" {
        let _ = url.set_scheme(if agent_url.scheme() == "ws" {
            "http"
        } else {
            "https"
        });
    }

    url
}

fn is_secure(url: &Url) -> bool {
    matches!(url.scheme(), "wss" | "https")
}

/// Posts a JSON body and returns the response's status and body, for the pairing request.
pub async fn post_json(
    url: &Url,
    certificate_pem: Option<&str>,
    post_quantum_fingerprint: Option<&str>,
    body: impl FnOnce() -> String,
) -> Result<(u16, String), String> {
    let tls = if is_secure(url) {
        Some(match post_quantum_fingerprint {
            Some(fingerprint) => tls::post_quantum_config(fingerprint),
            None => tls::client_config(certificate_pem)?,
        })
    } else {
        None
    };
    let stream = http::open_stream(url, tls).await?;
    let reader = http::send_on(
        url,
        stream,
        "POST",
        &[("Content-Type", "application/json")],
        body().as_bytes(),
    )
    .await?;
    let response = http::read_response(reader).await?;

    Ok((
        response.status,
        String::from_utf8_lossy(&response.body).into_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_endpoints_below_the_agent_url() {
        let url = |text: &str| Url::parse(text).unwrap();

        assert_eq!(
            hub_endpoint(&url("wss://10.0.0.5:7421"), "agent").as_str(),
            "wss://10.0.0.5:7421/agent"
        );
        assert_eq!(
            hub_endpoint(&url("wss://hub.example.com/fleetfrog"), "pair").as_str(),
            "https://hub.example.com/fleetfrog/pair"
        );
        assert_eq!(
            hub_endpoint(&url("ws://localhost:7421/"), "pair").as_str(),
            "http://localhost:7421/pair"
        );
    }
}
