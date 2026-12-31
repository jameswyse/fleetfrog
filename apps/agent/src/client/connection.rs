use crate::{config, http, hub::tls, paths};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::time::Duration;
use std::{env, fs};
use url::Url;

#[derive(Serialize, Deserialize)]
pub struct Account {
    pub hub: String,
    pub token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh: Option<Refresh>,
}

#[derive(Serialize, Deserialize)]
pub struct Refresh {
    pub login: String,
    pub client_id: String,
    pub token: String,
    pub expires_at: i64,
}

pub fn path() -> String {
    paths::join(&config::config_directory(), "client.json")
}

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

pub fn saved() -> Result<Option<Account>, String> {
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path())
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Could not open the saved sign-in.".into()),
    };
    let meta = file
        .metadata()
        .map_err(|_| "Could not check the saved sign-in.")?;
    if !meta.is_file()
        || meta.mode() & 0o077 != 0
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.len() > 65536
    {
        return Err("Check that client.json is a private file owned by you (mode 600).".into());
    }
    let account: Account =
        serde_json::from_reader(file).map_err(|_| "Could not read the saved sign-in.")?;
    if origin(&account.hub)? != account.hub || !safe_header(&account.token) {
        return Err("Invalid saved sign-in.".into());
    }
    Ok(Some(account))
}

pub(super) fn safe_header(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic())
}

pub fn account() -> Result<Account, String> {
    let hub = env::var("FLEETFROG_HUB_URL")
        .ok()
        .map(|s| origin(&s))
        .transpose()?;
    if let Some(token) = env::var_os("FLEETFROG_TOKEN") {
        let token = token
            .into_string()
            .ok()
            .filter(|t| safe_header(t))
            .ok_or("Check FLEETFROG_TOKEN.")?;
        return Ok(Account {
            hub: hub.ok_or("Set FLEETFROG_HUB_URL with FLEETFROG_TOKEN.")?,
            token,
            refresh: None,
        });
    }
    let account = saved()?.ok_or("Run `fleetfrog login <hub-url>` to sign in.")?;
    if hub.is_some_and(|url| url != account.hub) {
        return Err("The saved sign-in belongs to another hub. Check FLEETFROG_HUB_URL.".into());
    }
    Ok(account)
}

pub fn sign_in_status() -> Result<Option<(String, &'static str)>, String> {
    if env::var_os("FLEETFROG_TOKEN").is_some() {
        Ok(Some((account()?.hub, "environment")))
    } else {
        Ok(saved()?.map(|login| (login.hub, "saved")))
    }
}

pub async fn send(
    url: &Url,
    method: &str,
    headers: &[(&str, &str)],
    data: &[u8],
) -> Result<http::Response, String> {
    let config = match url.scheme() {
        "https" => Some(tls::client_config(None)?),
        "http" => None,
        _ => return Err("Expected an HTTP or HTTPS address.".into()),
    };
    http::request(url, config, method, headers, data)
        .await
        .map_err(|_| "Could not reach the hub. Check its address and TLS certificate.".into())
}

const VERSION: &str = "2026-07-28";
const INVALID: &str = "The hub returned an unexpected response.";

fn refused(message: &Value, reason: &str, detail: &str) -> Result<Option<Value>, String> {
    if message["method"] != "tools/call" {
        return Err(detail.into());
    }
    let error = json!({"reason":reason,"message":detail});
    Ok(Some(
        json!({"jsonrpc":"2.0","id":message["id"],"result":{"isError":true,"content":[{"type":"text","text":error.to_string()}]}}),
    ))
}

fn response_timeout(message: &Value) -> Option<Duration> {
    let params = &message["params"];
    let input = &params["arguments"];
    match params["name"].as_str()? {
        "caches-list" => Some(Duration::from_secs(63 * 60)),
        "containers-update" => Some(Duration::from_secs(13 * 60)),
        "containers-control" => Some(Duration::from_secs(110)),
        "actions-list"
            if input["target"].is_string()
                && matches!(
                    input["area"].as_str(),
                    Some("share-archive" | "restore-archive")
                ) =>
        {
            Some(Duration::from_secs(190))
        }
        _ => None,
    }
}

#[test]
fn cache_scans_outlast_the_hub_query_without_changing_approval_timeouts() {
    let timeout = |name| response_timeout(&json!({"params":{"name":name}}));
    assert!(timeout("caches-list").is_some_and(|window| window.as_secs() > 62 * 60));
    assert_eq!(timeout("caches-cleanup"), None);
}

#[test]
fn only_targeted_shared_archive_reviews_get_the_full_inspection_window() {
    let timeout = |name: &str, arguments: Value| {
        response_timeout(
            &json!({"method": "tools/call", "params": {"name": name, "arguments": arguments}}),
        )
    };
    assert_eq!(
        timeout("containers-control", json!({})),
        Some(Duration::from_secs(110))
    );
    assert_eq!(
        timeout("actions-list", json!({"area":"archive","target":"copy"})),
        None
    );
    for area in ["share-archive", "restore-archive"] {
        let input = json!({"area":area, "target":"copy"});
        assert_eq!(timeout("actions-list", json!({"area":area})), None);
        assert_eq!(timeout("actions-run", input.clone()), None);
        assert!(timeout("actions-list", input).is_some_and(|window| window.as_secs() > 180));
    }
}

fn calling_app(codex: Option<&str>, claude: Option<&str>) -> &'static str {
    match (
        codex.is_some_and(config::is_uuid),
        claude.is_some_and(config::is_uuid),
    ) {
        (true, false) => "Codex",
        (false, true) => "Claude Code",
        _ => "FleetFrog CLI",
    }
}

impl Account {
    async fn rpc(
        &self,
        message: &Value,
        session: &mut Option<String>,
    ) -> Result<Option<Value>, String> {
        let url = Url::parse(&format!("{}/mcp", self.hub)).map_err(|_| "Invalid hub address.")?;
        let token = match super::sign_in::access_token(self).await {
            Ok(Some(token)) => token,
            Ok(None) => {
                return refused(
                    message,
                    "Denied",
                    "Your sign-in has ended. Run `fleetfrog logout`, then `fleetfrog login` to sign in again.",
                );
            }
            Err(reason) => {
                return refused(
                    message,
                    "Unavailable",
                    &format!("{reason} The request wasn't sent."),
                );
            }
        };
        let auth = format!("Bearer {token}");
        let mut headers = vec![
            ("Authorization", auth.as_str()),
            ("Accept", "application/json, text/event-stream"),
            ("Content-Type", "application/json"),
        ];
        if let Some(handle) = session.as_deref() {
            headers.push(("Mcp-Session-Id", handle));
        }
        if let Some(version) = message
            .pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion")
            .and_then(Value::as_str)
        {
            let method = message["method"].as_str().ok_or(INVALID)?;
            if version != VERSION || !safe_header(method) {
                return Err("Unsupported MCP request.".into());
            }
            headers.extend([("MCP-Protocol-Version", VERSION), ("Mcp-Method", method)]);
            if let Some(name) = message["params"]["name"].as_str() {
                if !safe_header(name) {
                    return Err("Invalid MCP name.".into());
                }
                headers.push(("Mcp-Name", name));
            }
        }
        let body = serde_json::to_vec(message).unwrap();
        let pending = send(&url, "POST", &headers, &body);
        let response = if let Some(timeout) = response_timeout(message) {
            http::RESPONSE_TIMEOUT.scope(timeout, pending).await?
        } else {
            pending.await?
        };
        if let Some(handle) = response.session.filter(|s| safe_header(s)) {
            *session = Some(handle);
        }
        match response.status {
            401 | 403 => {
                return refused(
                    message,
                    "Denied",
                    "The hub refused access. Sign in again with `fleetfrog login`, or check FLEETFROG_TOKEN if you set it.",
                );
            }
            202 | 204 => return Ok(None),
            200 | 400 | 404 => {}
            status => return Err(format!("The hub returned HTTP {status}.")),
        }
        let raw = std::str::from_utf8(&response.body).map_err(|_| INVALID)?;
        let data = raw
            .lines()
            .find_map(|line| line.strip_prefix("data:"))
            .unwrap_or(raw);
        let mut value: Value = serde_json::from_str(data).map_err(|_| INVALID)?;
        if value["result"]["isError"] == true
            && let Some(Value::String(text)) = value.pointer_mut("/result/content/0/text")
        {
            *text = text.replace(&token, "[redacted]");
        }
        if value["jsonrpc"] != "2.0" || value["id"] != message["id"] {
            return Err(INVALID.into());
        }
        Ok(Some(value))
    }

    pub async fn call(&self, tool: &str, input: Value) -> Result<Value, String> {
        let app = calling_app(
            env::var("CODEX_THREAD_ID").ok().as_deref(),
            env::var("CLAUDE_CODE_SESSION_ID").ok().as_deref(),
        );
        let message = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
            "name":tool,"arguments":input,"_meta":{
                "io.modelcontextprotocol/protocolVersion":VERSION,
                "io.modelcontextprotocol/clientInfo":{"name":app,"version":crate::version::AGENT_VERSION},
                "io.modelcontextprotocol/clientCapabilities":{}
            }
        }});
        let change = input.get("commandId").is_some()
            || matches!(
                tool,
                "actions-run"
                    | "containers-control"
                    | "containers-cleanup"
                    | "caches-cleanup"
                    | "containers-update"
                    | "library-save"
                    | "library-archive"
                    | "library-restore"
                    | "library-trash"
                    | "library-cancel"
                    | "library-edit"
            );
        let failure = |reason: String| {
            let message = format!("{} ({})", reason, self.hub);
            if change {
                return json!({"reason":"Unavailable","message":format!("{message} The change may have been saved. Check before retrying."),"outcome":"Unknown"}).to_string();
            }
            message
        };
        let reply = self
            .rpc(&message, &mut None)
            .await
            .map_err(&failure)?
            .ok_or_else(|| failure(INVALID.into()))?;
        let result = &reply["result"];
        if !result.is_object() {
            return Err(
                "The hub could not run this command. Check the hub version and your arguments."
                    .into(),
            );
        }
        let text = result
            .pointer("/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("");
        if result["isError"] == true {
            let mut error = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
            if error["reason"] == "Invalid"
                && input.get("timeZone").is_some()
                && let Some(message) = error["message"].as_str()
            {
                error["message"] = json!(message.replace("timeZone:", "--time-zone:"));
            }
            if error["message"].is_string() && error["reason"].is_string() {
                return Err(error.to_string().replace(&self.token, "[redacted]"));
            }
            return Err("The hub refused this request.".into());
        }
        if let Some(value) = result.get("structuredContent") {
            return Ok(value.clone());
        }
        if text.is_empty() {
            return Err(INVALID.into());
        }
        Ok(json!(text))
    }

    pub async fn version(&self) -> Result<String, String> {
        let response = self.rpc(&initialize(), &mut None).await?.ok_or(INVALID)?;
        crate::update::release_version(&response["result"]["serverInfo"])
            .map(str::to_owned)
            .ok_or_else(|| "The hub did not return a release version.".into())
    }

    pub async fn serve(&self) -> Result<(), String> {
        let mut session = None;
        let mut start = None;
        for line in io::stdin().lock().lines() {
            let line = line.map_err(|_| "Could not read an MCP request.")?;
            let request: Value =
                serde_json::from_str(&line).map_err(|_| "Expected one JSON request per line.")?;
            if request["method"] == "initialize" {
                start = Some(request.clone());
            }
            let result = async {
                if session.is_none()
                    && request["method"] != "initialize"
                    && let Some(init) = &start
                {
                    self.rpc(init, &mut session).await?;
                    self.rpc(
                        &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                        &mut session,
                    )
                    .await?;
                }
                let pending = self.rpc(&request, &mut session);
                if request["params"]["name"] == "caches-list" {
                    return tokio::time::timeout(Duration::from_secs(180), pending)
                        .await
                        .unwrap_or_else(|_| refused(
                            &request,
                            "Unavailable",
                            "The cache scan took longer than three minutes. Run it from Clean up or the FleetFrog CLI.",
                        ));
                }
                pending.await
            }
            .await;
            let reply = match result {
                Ok(Some(reply)) => reply,
                Ok(None) => continue,
                Err(_) => {
                    session = None;
                    if request.get("id").is_none() {
                        continue;
                    }
                    json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":-32603,"message":"No confirmed reply from FleetFrog. Check whether any changes were saved before retrying."}})
                }
            };
            writeln!(io::stdout().lock(), "{reply}").map_err(|_| "Could not send an MCP reply.")?;
        }
        Ok(())
    }
}

fn initialize() -> Value {
    json!({"jsonrpc":"2.0","method":"initialize","id":1,"params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fleetfrog","version":crate::version::AGENT_VERSION}}})
}

#[test]
fn service_update_waits_longer_than_the_hub_for_cli_and_mcp() {
    let call = json!({"method":"tools/call","params":{"name":"containers-update","arguments":{"machine":"mac","container":"web"}}});
    assert_eq!(response_timeout(&call), Some(Duration::from_secs(13 * 60)));
}

#[test]
fn names_only_an_unambiguous_calling_app() {
    let id = Some("ba01c84c-7a49-4a3c-bc87-c77d4490a9e1");
    assert_eq!(calling_app(id, None), "Codex");
    assert_eq!(calling_app(None, id), "Claude Code");
    assert_eq!(calling_app(id, id), "FleetFrog CLI");
    assert_eq!(calling_app(Some("unknown"), None), "FleetFrog CLI");
}
