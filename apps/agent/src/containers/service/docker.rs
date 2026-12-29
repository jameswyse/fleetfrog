use std::time::Duration;

use serde_json::Value;

use super::{CHANGED, INCOMPLETE, Result, text};
use crate::containers::open_with_body;

pub(super) const UNKNOWN: &str =
    "Docker didn't confirm the change. Check the service before trying again.";
pub(super) const FAILED: &str = "Docker couldn't update the service. Check Docker on the machine.";

pub(super) fn id(value: &str) -> Result<&str> {
    if value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err(CHANGED)
    }
}

pub(super) fn name(value: &str) -> Result<&str> {
    if value.is_empty()
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(CHANGED);
    }
    Ok(value)
}

pub(super) fn query(args: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(args)
        .finish()
}

#[derive(Clone, Copy)]
pub(super) struct Docker<'a>(pub &'a str);

impl Docker<'_> {
    async fn call(
        &self,
        method: &str,
        endpoint: &str,
        body: Option<&Value>,
    ) -> Result<crate::http::Response> {
        let bytes = body
            .map(serde_json::to_vec)
            .transpose()
            .map_err(|_| INCOMPLETE)?
            .unwrap_or_default();
        let timeout = if endpoint.starts_with("/images/create?") {
            Duration::from_secs(600)
        } else {
            Duration::from_secs(120)
        };
        tokio::time::timeout(
            timeout,
            crate::http::RESPONSE_TIMEOUT.scope(timeout, async {
                let stream = open_with_body(self.0, method, endpoint, &bytes)
                    .await
                    .map_err(|_| UNKNOWN)?;
                crate::http::read_response(stream)
                    .await
                    .map_err(|_| UNKNOWN)
            }),
        )
        .await
        .map_err(|_| UNKNOWN)?
    }

    pub async fn read(&self, path: &str) -> Result<Option<Value>> {
        let response = self.call("GET", path, None).await?;
        match response.status {
            200 => serde_json::from_slice(&response.body)
                .map(Some)
                .map_err(|_| INCOMPLETE),
            404 => Ok(None),
            _ => Err(FAILED),
        }
    }

    pub async fn daemon(&self) -> Result<String> {
        let info = self.read("/info").await?.ok_or(INCOMPLETE)?;
        Ok(text(&info["ID"])?.to_owned())
    }

    pub async fn inspect(&self, container: &str) -> Result<Option<Value>> {
        let current = self
            .read(&format!("/containers/{}/json", id(container)?))
            .await?;
        if current.as_ref().is_some_and(|data| data["Id"] != container) {
            return Err(CHANGED);
        }
        Ok(current)
    }

    pub async fn required(&self, container: &str) -> Result<Value> {
        self.inspect(container).await?.ok_or(CHANGED)
    }

    pub async fn post(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        let response = self.call("POST", path, body).await?;
        if !(200..300).contains(&response.status) {
            return Err(FAILED);
        }
        if response.body.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&response.body).map_err(|_| UNKNOWN)
    }

    pub async fn pull(&self, repository: &str, digest: &str, platform: &str) -> Result<()> {
        let args = query(&[
            ("fromImage", repository),
            ("tag", digest),
            ("platform", platform),
        ]);
        let response = self
            .call("POST", &format!("/images/create?{args}"), None)
            .await?;
        if response.status != 200 {
            return Err(FAILED);
        }
        let mut received = false;
        for record in serde_json::Deserializer::from_slice(&response.body).into_iter::<Value>() {
            let record = record.map_err(|_| FAILED)?;
            if !record["error"].is_null() || !record["errorDetail"].is_null() {
                return Err(
                    "Docker couldn't pull the new image. Check access to the registry on the machine.",
                );
            }
            received = true;
        }
        if !received {
            return Err(UNKNOWN);
        }
        Ok(())
    }

    pub async fn rename(&self, container: &str, target: &str) -> Result<()> {
        let endpoint = format!(
            "/containers/{}/rename?name={}",
            id(container)?,
            name(target)?
        );
        self.post(&endpoint, None).await?;
        let check = self.required(container).await?;
        if text(&check["Name"])?.strip_prefix('/') != Some(target) {
            return Err(CHANGED);
        }
        Ok(())
    }

    pub async fn remove_stopped(&self, container: &str) -> Result<()> {
        let current = self.required(container).await?;
        if current["State"]["Running"] != false
            || !matches!(
                current["State"]["Status"].as_str(),
                Some("created" | "exited")
            )
        {
            return Err(CHANGED);
        }
        let response = self
            .call(
                "DELETE",
                &format!("/containers/{}?v=false&force=false", id(container)?),
                None,
            )
            .await?;
        if response.status != 204 {
            return Err(FAILED);
        }
        Ok(())
    }
}
