use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Error as SocketError, Message};
use url::Url;

use super::address::{data_folder, find_address, find_program};
use super::run;
use crate::cancel::Cancel;
use crate::http::{OpenError, RESPONSE_TOO_LARGE, Response, open_stream, request};
use crate::installed_programs::PATIENCE;
use crate::log;

const PROTOCOL: &str = "2";
const VERSION_REFUSALS: [&str; 2] = [
    "does not support database migration",
    "would change its database schema",
];
const PATIENCE_PER_REQUEST: Duration = Duration::from_secs(60);

pub const READ: &str = "orchestration:read";
pub const OPERATE: &str = "orchestration:operate";

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unavailable {
    NotAllowed,
    NotInstalled,
    NotRunning,
    NoLocalAddress,
    Unrecognised,
    VersionMismatch,
    TooLarge,
    TooSlow,
    Failed,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IssuedSession {
    session_id: String,
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub project_settings_folded: bool,
    pub project_settings_overrides: HashMap<String, Map<String, Value>>,
}

pub struct Refused {
    pub detail: Option<String>,
}

pub struct T3Server {
    address: Url,
    program: PathBuf,
    session: IssuedSession,
}

pub fn decode<T: DeserializeOwned>(body: &[u8]) -> Result<T, Unavailable> {
    serde_json::from_slice(body).map_err(|_| Unavailable::Unrecognised)
}

pub fn check(response: Response) -> Result<Vec<u8>, Unavailable> {
    match response.status {
        200 => Ok(response.body),
        503 => Err(Unavailable::NotRunning),
        400 | 404 | 405 | 426 => Err(Unavailable::Unrecognised),
        _ => Err(Unavailable::Failed),
    }
}

pub async fn ask(
    url: &Url,
    tls: Option<rustls::ClientConfig>,
    method: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> Result<Response, Unavailable> {
    let asking = request(url, tls, method, headers, body);

    match tokio::time::timeout(PATIENCE_PER_REQUEST, asking).await {
        Err(_) => Err(Unavailable::TooSlow),
        Ok(Err(error)) if error == RESPONSE_TOO_LARGE => Err(Unavailable::TooLarge),
        Ok(answer) => answer.map_err(|_| Unavailable::NotRunning),
    }
}

fn explain(refusal: &str) -> Unavailable {
    let says = |message| refusal.contains(message);

    if says("No running T3 Code server") || says("Could not reach the running T3 Code server") {
        Unavailable::NotRunning
    } else if says("requires HTTPS or localhost") {
        Unavailable::NoLocalAddress
    } else {
        Unavailable::Unrecognised
    }
}

impl T3Server {
    #[cfg(test)]
    pub fn at_address(address: Url) -> T3Server {
        T3Server {
            address,
            program: PathBuf::new(),
            session: IssuedSession {
                session_id: "session".into(),
                token: "token".into(),
            },
        }
    }

    pub async fn open(scopes: &[&str], stopping: &Cancel) -> Result<T3Server, Unavailable> {
        let program = find_program().ok_or(Unavailable::NotInstalled)?;
        let printed = run(&program, &["mcp", "url", "--json"], PATIENCE, stopping)
            .await
            .map_err(|_| Unavailable::Failed)?;

        if !printed.status.success() {
            return Err(explain(&String::from_utf8_lossy(&printed.stderr)));
        }

        let data = data_folder();
        let address = stopping
            .unless_cancelled(find_address(decode(&printed.stdout)?, &data))
            .await
            .unwrap_or(Err(Unavailable::Failed))?;
        let mut args = vec![
            "auth",
            "session",
            "issue",
            "--json",
            "--ttl",
            "5m",
            "--label",
            "FleetFrog",
        ];

        for scope in scopes {
            args.extend(["--scope", scope]);
        }

        let issued = run(&program, &args, PATIENCE, &Cancel::new())
            .await
            .map_err(|_| Unavailable::Failed)?;

        if !issued.status.success() {
            let refusal = String::from_utf8_lossy(&issued.stderr);

            return Err(
                if VERSION_REFUSALS.iter().any(|says| refusal.contains(says)) {
                    Unavailable::VersionMismatch
                } else {
                    Unavailable::Failed
                },
            );
        }

        Ok(T3Server {
            address,
            session: decode(&issued.stdout)?,
            program,
        })
    }

    pub async fn close(self) {
        let args = ["auth", "session", "revoke", &self.session.session_id];
        let revoked = run(&self.program, &args, PATIENCE, &Cancel::new()).await;

        if !revoked.is_ok_and(|finished| finished.status.success()) {
            log::warning_only(
                "Could not end the agent's T3 Code session early. It ends by itself within five minutes",
            );
        }
    }

    fn at(&self, path: &str) -> Url {
        self.address
            .join(path)
            .expect("every path here is a valid relative URL")
    }

    async fn send(&self, method: &str, path: &str, body: &[u8]) -> Result<Response, Unavailable> {
        let bearer = format!("Bearer {}", self.session.token);
        let headers = [
            ("Authorization", bearer.as_str()),
            ("Content-Type", "application/json"),
            ("x-t3-orchestration-protocol", PROTOCOL),
        ];

        ask(&self.at(path), None, method, &headers, body).await
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Unavailable> {
        decode(&check(self.send("GET", path, &[]).await?)?)
    }

    pub async fn mutate_project<T: DeserializeOwned>(
        &self,
        command: &Value,
    ) -> Result<Result<T, Refused>, Unavailable> {
        #[derive(Deserialize)]
        struct Refusal {
            detail: Option<String>,
        }

        let response = self
            .send(
                "POST",
                "/api/projects/mutate",
                command.to_string().as_bytes(),
            )
            .await?;

        if matches!(response.status, 400 | 500) {
            return Ok(Err(Refused {
                detail: serde_json::from_slice::<Refusal>(&response.body)
                    .ok()
                    .and_then(|refusal| refusal.detail),
            }));
        }

        decode(&check(response)?).map(Ok)
    }

    pub async fn project_settings(&self) -> Result<ProjectSettings, Unavailable> {
        let reply = tokio::time::timeout(PATIENCE_PER_REQUEST, self.ask_for_settings())
            .await
            .map_err(|_| Unavailable::TooSlow)?
            .map_err(|_| Unavailable::Failed)?
            .ok_or(Unavailable::Unrecognised)?;

        serde_json::from_value(reply).map_err(|_| Unavailable::Unrecognised)
    }

    async fn ask_for_settings(&self) -> Result<Option<Value>, SocketError> {
        let refused =
            |error: OpenError| SocketError::Io(std::io::Error::other(String::from(error)));
        let mut url = self.at("/ws");

        url.set_query(Some(&format!("orchestrationProtocol={PROTOCOL}")));

        let stream = open_stream(&url, None).await.map_err(refused)?;

        let _ = url.set_scheme("ws");
        let mut upgrade = url.as_str().into_client_request()?;
        let bearer = HeaderValue::from_str(&format!("Bearer {}", self.session.token))?;

        upgrade.headers_mut().insert("authorization", bearer);

        let (mut socket, _) = tokio_tungstenite::client_async(upgrade, stream).await?;
        let question = json!({
            "_tag": "Request",
            "id": "1",
            "tag": "server.getSettings",
            "payload": {},
            "headers": [],
        });

        socket.send(Message::text(question.to_string())).await?;

        while let Some(frame) = socket.next().await {
            let Message::Text(text) = frame? else {
                continue;
            };
            let Ok(received) = serde_json::from_str::<Value>(&text) else {
                return Ok(None);
            };
            let messages = match received {
                Value::Array(messages) => messages,
                message => vec![message],
            };

            for mut message in messages {
                if message["_tag"] == "Exit" && message["requestId"] == "1" {
                    let _ = socket.close(None).await;
                    let answered = message["exit"]["_tag"] == "Success";

                    return Ok(answered.then(|| message["exit"]["value"].take()));
                }
            }
        }

        Ok(None)
    }
}
