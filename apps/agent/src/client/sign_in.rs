use super::connection::{Account, Refresh, origin, path, safe_header, saved, send};
use crate::{config, files, machine, time::Utc};
use aws_lc_rs::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde_json::{Value, json};
use std::io::{IsTerminal, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::{
    env, fs, io,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::timeout,
};
use url::{Url, form_urlencoded};

const MANUAL: &str = "http://127.0.0.1/fleetfrog/enter-code";
const FAILED: &str = "Sign-in failed. Start again with `fleetfrog login`.";
const CANCELLED: &str = "Sign-in cancelled.";

fn client_name(hostname: &str) -> String {
    let hostname = hostname.trim();
    let hostname = hostname
        .strip_suffix(".local")
        .unwrap_or(hostname)
        .trim_end();
    if hostname.is_empty() {
        return "FleetFrog CLI".into();
    }

    let mut name = String::from("FleetFrog CLI on ");
    let mut units = name.len();
    for ch in hostname.chars() {
        units += ch.len_utf16();
        if units > 100 {
            break;
        }
        name.push(ch);
    }
    name
}

fn nonce() -> String {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system has randomness");
    URL_SAFE_NO_PAD.encode(bytes)
}

fn open_browser(link: &Url) -> bool {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(link.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok()
}

async fn callback(listener: TcpListener, hub: &str, state: &str) -> Result<String, String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|_| FAILED)?;
        let mut data = [0u8; 8192];
        let mut size = 0;
        let request = timeout(Duration::from_secs(5), async {
            while size < data.len() && !data[..size].windows(4).any(|s| s == b"\r\n\r\n") {
                let read = stream.read(&mut data[size..]).await?;
                if read == 0 {
                    break;
                }
                size += read;
            }
            Ok::<(), io::Error>(())
        })
        .await;
        if !matches!(request, Ok(Ok(()))) {
            continue;
        }
        let text = String::from_utf8_lossy(&data[..size]);
        let Some(target) = text
            .strip_prefix("GET ")
            .and_then(|s| s.split_once(' '))
            .map(|(path, _)| path)
        else {
            continue;
        };
        let Some(query) = target.strip_prefix("/fleetfrog/callback?") else {
            continue;
        };
        let params = form_urlencoded::parse(query.as_bytes());
        let get = |key: &str| {
            params
                .clone()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned())
        };
        if get("state").as_deref() != Some(state) || get("iss").as_deref() != Some(hub) {
            let _ = stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }
        let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nReturn to your terminal to finish signing in to FleetFrog.").await;
        return get("code").ok_or_else(|| CANCELLED.into());
    }
}

fn form(fields: &[(&str, &str)]) -> String {
    form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields.iter().copied())
        .finish()
}

fn token_challenge(secret: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, secret.as_bytes()))
}

fn token_form(fields: &[(&str, &str)], challenge: &str) -> String {
    let mut body = form_urlencoded::Serializer::new(String::new());
    body.extend_pairs(fields.iter().copied());
    if let Ok(Some(pairing)) = config::load_agent_config() {
        let hint = STANDARD.encode(digest::digest(
            &digest::SHA256,
            format!("{challenge}{}", pairing.machine_id).as_bytes(),
        ));
        body.append_pair("fleetfrog_machine_hint", &hint);
    }
    body.finish()
}

async fn post(hub: &str, endpoint: &str, kind: &str, body: &str) -> Result<Value, String> {
    let url = Url::parse(&format!("{hub}/oauth/{endpoint}")).map_err(|_| FAILED)?;
    let reply = send(&url, "POST", &[("Content-Type", kind)], body.as_bytes()).await?;
    read_reply(endpoint, reply)
}

fn read_reply(endpoint: &str, reply: crate::http::Response) -> Result<Value, String> {
    if !(200..300).contains(&reply.status) {
        return Err(format!(
            "The hub refused {endpoint} (HTTP {}).",
            reply.status
        ));
    }
    if endpoint == "revoke" {
        return if reply.status == 200 && reply.body.is_empty() {
            Ok(Value::Null)
        } else {
            Err("The hub did not confirm revocation. Check Settings > Clients.".into())
        };
    }
    serde_json::from_slice(&reply.body).map_err(|_| FAILED.into())
}

const FORM: &str = "application/x-www-form-urlencoded";

async fn revoke(account: &Account) -> Result<(), String> {
    let token = account
        .refresh
        .as_ref()
        .map_or(&account.token, |r| &r.token);
    post(&account.hub, "revoke", FORM, &form(&[("token", token)])).await?;
    Ok(())
}

fn open_lock() -> Result<fs::File, String> {
    if env::var_os("FLEETFROG_TOKEN").is_some() {
        return Err("Unset FLEETFROG_TOKEN to manage your saved sign-in.".into());
    }
    config::ensure_config_writable().map_err(|_| "Cannot save a sign-in in the config folder.")?;
    fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(format!("{}.lock", path()))
        .map_err(|_| "Cannot lock the saved sign-in.".into())
}

fn lock() -> Result<fs::File, String> {
    let lock = open_lock()?;
    lock.try_lock()
        .map_err(|_| "Another login or logout is in progress.")?;
    Ok(lock)
}

fn credentials(hub: String, client_id: String, login: String, grant: &Value) -> Option<Account> {
    let token = grant["access_token"]
        .as_str()
        .filter(|s| safe_header(s))?
        .to_owned();
    let refresh = if let Some(value) = grant.get("refresh_token") {
        let lifetime = grant["expires_in"].as_i64()?.checked_mul(1000)?;
        Some(Refresh {
            login,
            client_id,
            token: value.as_str().filter(|s| safe_header(s))?.to_owned(),
            expires_at: Utc::now().millis().checked_add(lifetime)?,
        })
    } else {
        None
    };
    Some(Account {
        hub,
        token,
        refresh,
    })
}

pub(super) async fn access_token(account: &Account) -> Result<Option<String>, String> {
    let Some(original) = &account.refresh else {
        return Ok(Some(account.token.clone()));
    };
    let due = |refresh: &Refresh| refresh.expires_at <= Utc::now().millis() + 60_000;
    if !due(original) {
        return Ok(Some(account.token.clone()));
    }
    let lock = open_lock()?;
    lock.lock().map_err(|_| "Cannot lock the saved sign-in.")?;
    let changed = "The saved sign-in changed. Start the command again.";
    let current = saved()?.ok_or(changed)?;
    let refresh = current.refresh.ok_or(changed)?;
    if current.hub != account.hub || refresh.login != original.login {
        return Err(changed.into());
    }
    if !due(&refresh) {
        return Ok(Some(current.token));
    }
    let fields = token_form(
        &[
            ("grant_type", "refresh_token"),
            ("client_id", &refresh.client_id),
            ("resource", &format!("{}/mcp", account.hub)),
            ("refresh_token", &refresh.token),
        ],
        &token_challenge(&refresh.token),
    );
    let url = Url::parse(&format!("{}/oauth/token", current.hub)).map_err(|_| FAILED)?;
    let headers = [("Content-Type", FORM)];
    let renew = || send(&url, "POST", &headers, fields.as_bytes());
    let reply = match timeout(Duration::from_secs(20), renew()).await {
        Ok(Ok(reply)) => reply,
        _ => renew().await?,
    };
    if reply.status == 400
        && serde_json::from_slice::<Value>(&reply.body)
            .is_ok_and(|body| body["error"] == "invalid_grant")
    {
        return Ok(None);
    }
    let grant = read_reply("token", reply)?;
    let next = credentials(current.hub, refresh.client_id, refresh.login, &grant)
        .filter(|a| a.refresh.is_some())
        .ok_or("The hub didn't return a new sign-in. Try again.")?;
    files::replace_private(&path(), &serde_json::to_vec(&next).unwrap()).map_err(
        |_| "Could not save the renewed sign-in. Check the config folder and try again.",
    )?;
    Ok(Some(next.token))
}

pub async fn logout() -> Result<Value, String> {
    let _lock = lock()?;
    let Some(account) = saved()? else {
        return Ok(json!({"signedIn":false}));
    };
    revoke(&account).await?;
    fs::remove_file(path()).map_err(|_| "Sign-in revoked. Could not remove client.json.")?;
    Ok(json!({"signedIn":false,"hub":account.hub}))
}

pub async fn login(raw: Option<&str>, manual: bool, insecure: bool) -> Result<Value, String> {
    let env_hub = env::var("FLEETFROG_HUB_URL").ok();
    let hub = origin(
        raw.or(env_hub.as_deref())
            .ok_or("Give the hub address or set FLEETFROG_HUB_URL.")?,
    )?;
    let url = Url::parse(&hub).map_err(|_| FAILED)?;
    if !insecure
        && url.scheme() == "http"
        && !crate::pairing::LOOPBACK_HOSTS.contains(&url.host_str().unwrap_or(""))
    {
        return Err("Use HTTPS to protect your sign-in. Pass --insecure only when another service such as Tailscale encrypts the connection.".into());
    }
    let _lock = lock()?;
    if saved()?.is_some() {
        return Err("Already signed in. Run `fleetfrog logout` before changing accounts.".into());
    }
    let listener = if manual {
        None
    } else {
        Some(
            TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|_| "Cannot listen for approval. Use --no-browser.")?,
        )
    };
    let redirect = match &listener {
        Some(socket) => format!(
            "http://{}/fleetfrog/callback",
            socket.local_addr().map_err(|_| FAILED)?
        ),
        None => MANUAL.into(),
    };
    let client = post(
        &hub,
        "register",
        "application/json",
        &json!({"client_name":client_name(&machine::hostname()),"redirect_uris":[redirect],"grant_types":["authorization_code","refresh_token"]})
            .to_string(),
    )
    .await?;
    let id = client["client_id"].as_str().ok_or(FAILED)?;
    let verifier = nonce();
    let challenge = token_challenge(&verifier);
    let state = nonce();
    let resource = format!("{hub}/mcp");
    let mut link = Url::parse(&format!("{hub}/oauth/authorize")).map_err(|_| FAILED)?;
    link.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", id),
        ("redirect_uri", &redirect),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("state", &state),
        ("resource", &resource),
    ]);
    let code = if let Some(listener) = listener {
        if !open_browser(&link) {
            return Err("Could not open a browser. Run `fleetfrog login --no-browser`.".into());
        }
        let _ = writeln!(
            io::stderr(),
            "Approve access in your browser. If it didn't open, use --no-browser.\n{link}"
        );
        timeout(Duration::from_secs(300), callback(listener, &hub, &state))
            .await
            .map_err(|_| "Sign-in timed out.")??
    } else {
        writeln!(
            io::stderr(),
            "Open this link to approve access.\n{link}\nPaste the one-use code here and press Enter."
        ).map_err(|_| CANCELLED)?;
        let line = if io::stdin().is_terminal() {
            rpassword::read_password().map_err(|_| CANCELLED)?
        } else {
            let mut line = String::new();
            io::stdin().read_line(&mut line).map_err(|_| CANCELLED)?;
            line
        };
        let code = line.trim();
        if code.is_empty() {
            return Err(CANCELLED.into());
        }
        code.to_owned()
    };
    let fields = token_form(
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("client_id", id),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
            ("resource", &resource),
        ],
        &challenge,
    );
    let unknown = "Could not confirm sign-in. Check Settings > Clients and revoke any new FleetFrog CLI grant before trying again.";
    let grant = post(&hub, "token", FORM, &fields)
        .await
        .map_err(|_| unknown)?;
    let account = credentials(hub, id.to_owned(), nonce(), &grant).ok_or(unknown)?;
    if files::replace_private(&path(), &serde_json::to_vec(&account).unwrap()).is_err() {
        revoke(&account).await.map_err(
            |_| "Could not save your sign-in. Revoke FleetFrog CLI in Settings on the hub.",
        )?;
        return Err("Could not save your sign-in. The grant was revoked.".into());
    }
    Ok(json!({"signedIn":true,"hub":account.hub}))
}

#[cfg(test)]
mod tests {
    use super::client_name;

    #[test]
    fn sign_in_names_identify_the_host_within_the_hub_limit() {
        assert_eq!(client_name("mini.local"), "FleetFrog CLI on mini");
        assert_eq!(
            client_name("dev.local.net"),
            "FleetFrog CLI on dev.local.net"
        );
        assert_eq!(client_name(""), "FleetFrog CLI");
        assert_eq!(client_name(".local"), "FleetFrog CLI");
        assert_eq!(client_name(&"a".repeat(90)).len(), 100);
        assert_eq!(
            client_name(&"🐸".repeat(42)),
            format!("FleetFrog CLI on {}", "🐸".repeat(41))
        );
    }
}
