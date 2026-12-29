use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use crate::config::load_policy;
use crate::hub::rpc::HubClient;
use crate::process::run_tool;
use crate::protocol::{AgentRequest, Tier};

pub mod cleanup;
pub mod control;
pub mod logs;
pub mod service;
pub mod updates;

const FULL_INTERVAL: Duration = Duration::from_secs(300);
const VISIBLE_INTERVAL: Duration = Duration::from_secs(30);

pub fn allowed() -> bool {
    load_policy().is_ok_and(|policy| policy.allows(Tier::Containers))
}

#[derive(Deserialize, Default)]
struct Compose {
    #[serde(rename = "io.fleetfrog.image-tag")]
    source: Option<String>,
    #[serde(rename = "io.fleetfrog.replacement")]
    replacement: Option<String>,
    #[serde(rename = "io.fleetfrog.previous-id")]
    previous_id: Option<String>,
    #[serde(rename = "com.getarcaneapp.arcane.updater")]
    arcane: Option<String>,
    #[serde(rename = "com.centurylinklabs.watchtower.enable")]
    watchtower: Option<String>,
    #[serde(rename = "com.centurylinklabs.watchtower.monitor-only")]
    monitor_only: Option<String>,
    #[serde(rename = "com.docker.compose.project")]
    project: Option<String>,
    #[serde(rename = "com.docker.compose.service")]
    service: Option<String>,
    #[serde(rename = "com.docker.compose.oneoff")]
    one_off: Option<String>,
    #[serde(rename = "com.docker.compose.depends_on")]
    depends_on: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Mount {
    #[serde(rename = "Type")]
    kind: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Networks {
    networks: Option<BTreeMap<String, serde::de::IgnoredAny>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct PublishedPort {
    public_port: Option<u16>,
    private_port: u16,
    #[serde(rename = "Type")]
    protocol: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Summary {
    id: String,
    names: Vec<String>,
    command: Option<String>,
    image: String,
    #[serde(rename = "ImageID")]
    image_id: String,
    state: String,
    status: String,
    created: u64,
    labels: Option<Compose>,
    ports: Option<Vec<PublishedPort>>,
    mounts: Option<Vec<Mount>>,
    network_settings: Option<Networks>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
struct Container {
    #[serde(skip_serializing_if = "Option::is_none")]
    update: Option<updates::Check>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement: Option<service::State>,
    #[serde(skip)]
    manager: Option<String>,
    #[serde(skip)]
    previous_id: Option<String>,
    id: String,
    name: String,
    image: String,
    image_id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    protected: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    one_off: bool,
    #[serde(skip)]
    dependencies: Vec<String>,
    created: u64,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<u32>,
    health: Option<String>,
    project: Option<String>,
    service: Option<String>,
    ports: Vec<String>,
    volumes: Vec<String>,
    networks: Vec<String>,
}

impl From<Summary> for Container {
    fn from(row: Summary) -> Self {
        let labels = row.labels.unwrap_or_default();
        let health = if row.status.contains("(unhealthy)") {
            Some("unhealthy")
        } else if row.status.contains("(healthy)") {
            Some("healthy")
        } else if row.status.contains("(health: starting)") {
            Some("starting")
        } else {
            None
        };
        let mut ports: Vec<_> = row
            .ports
            .unwrap_or_default()
            .into_iter()
            .filter_map(|port| {
                Some(format!(
                    "{} → {}/{}",
                    port.public_port?, port.private_port, port.protocol
                ))
            })
            .collect();
        ports.sort();
        ports.dedup();
        let mut volumes: Vec<_> = row
            .mounts
            .unwrap_or_default()
            .into_iter()
            .filter(|m| m.kind == "volume")
            .filter_map(|m| m.name)
            .collect();
        volumes.sort();
        volumes.dedup();
        Self {
            update: None,
            replacement: labels.replacement.as_deref().and_then(|token| {
                row.names
                    .first()
                    .is_some_and(|name| name.ends_with(&format!("-new-{token}")))
                    .then_some(service::State::Blocked)
            }),
            manager: updates::manager(&labels),
            previous_id: labels.previous_id.clone(),
            one_off: labels
                .one_off
                .is_some_and(|value| value.eq_ignore_ascii_case("true")),
            dependencies: labels
                .depends_on
                .iter()
                .flat_map(|value| value.split(','))
                .filter_map(|entry| entry.split(':').next())
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
            protected: row.command.as_deref().is_some_and(|command| {
                command.contains("fleetfrog-hub")
                    || command.contains("fleetfrog agent")
                    || (command.contains("dist/main.mjs")
                        && labels.service.as_deref() == Some("hub"))
            }),
            name: row
                .names
                .first()
                .map(|s| s.trim_start_matches('/').to_owned())
                .unwrap_or_else(|| row.id.clone()),
            id: row.id,
            image: if row.image == row.image_id && labels.replacement.is_some() {
                labels.source.unwrap_or(row.image)
            } else {
                row.image
            },
            image_id: row.image_id,
            created: row.created,
            exit_code: row
                .status
                .strip_prefix("Exited (")
                .and_then(|text| text.split_once(')'))
                .and_then(|(code, _)| code.parse().ok()),
            state: row.state,
            health: health.map(str::to_owned),
            project: labels.project,
            service: labels.service,
            ports,
            volumes,
            networks: row
                .network_settings
                .and_then(|n| n.networks)
                .unwrap_or_default()
                .into_keys()
                .collect(),
        }
    }
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Image {
    #[serde(alias = "Id")]
    id: String,
    #[serde(alias = "RepoTags")]
    tags: Option<Vec<String>>,
    #[serde(alias = "Created")]
    created: i64,
    #[serde(alias = "Size")]
    size: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct VolumeList {
    volumes: Option<Vec<Volume>>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Volume {
    #[serde(
        alias = "CreatedAt",
        rename = "createdAt",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    created_at: Option<String>,
    #[serde(alias = "Name")]
    name: String,
    #[serde(alias = "Driver")]
    driver: String,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Network {
    #[serde(alias = "Id")]
    id: String,
    #[serde(alias = "Name")]
    name: String,
    #[serde(alias = "Driver")]
    driver: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Inventory {
    #[serde(
        default,
        rename = "checkingUpdates",
        skip_serializing_if = "std::ops::Not::not"
    )]
    checking_updates: bool,
    containers: Vec<Container>,
    images: Vec<Image>,
    volumes: Vec<Volume>,
    networks: Vec<Network>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(tag = "_tag")]
pub enum Reading {
    Ready { inventory: Inventory },
    Missing,
    Unavailable,
    Denied,
    Remote,
    TooLarge,
}

fn desktop_socket(home: &str) -> Option<String> {
    [
        format!("{home}/.docker/run/docker.sock"),
        format!("{home}/.orbstack/run/docker.sock"),
    ]
    .into_iter()
    .find(|p| Path::new(p).exists())
}

pub async fn socket() -> Result<String, Reading> {
    let home = crate::paths::home();
    let host = if let Some(host) =
        crate::paths::env("DOCKER_HOST").filter(|_| crate::paths::env("DOCKER_CONTEXT").is_none())
    {
        host
    } else {
        match run_tool(
            "docker",
            &home,
            &[
                "context",
                "inspect",
                "--format",
                "{{.Endpoints.docker.Host}}",
            ],
        )
        .await
        {
            Ok(host) => {
                if host.trim() == "unix:///var/run/docker.sock"
                    && !Path::new("/var/run/docker.sock").exists()
                    && crate::paths::env("DOCKER_CONTEXT").is_none()
                    && let Some(path) = desktop_socket(&home)
                {
                    return Ok(path);
                }
                host
            }
            Err(e) if e.message == "spawn docker ENOENT" => {
                return desktop_socket(&home)
                    .or_else(|| {
                        Path::new("/var/run/docker.sock")
                            .exists()
                            .then(|| "/var/run/docker.sock".to_owned())
                    })
                    .ok_or(Reading::Missing);
            }
            Err(_) => return Err(Reading::Unavailable),
        }
    };
    host.trim()
        .strip_prefix("unix://")
        .filter(|p| p.starts_with('/'))
        .map(str::to_owned)
        .ok_or(Reading::Remote)
}

async fn request(socket: &str, method: &str, path: &str) -> Result<crate::http::Response, Reading> {
    let stream = open(socket, method, path).await?;
    crate::http::read_response(stream)
        .await
        .map_err(|_| Reading::Unavailable)
}

async fn open(socket: &str, method: &str, path: &str) -> Result<BufReader<UnixStream>, Reading> {
    open_with_body(socket, method, path, &[]).await
}

async fn open_with_body(
    socket: &str,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<BufReader<UnixStream>, Reading> {
    if !path.starts_with('/') || path.bytes().any(|b| b.is_ascii_control() || b == b' ') {
        return Err(Reading::Unavailable);
    }
    let mut stream = UnixStream::connect(socket).await.map_err(|e| {
        if e.kind() == ErrorKind::PermissionDenied {
            Reading::Denied
        } else {
            Reading::Unavailable
        }
    })?;
    let content_type = if body.is_empty() {
        ""
    } else {
        "Content-Type: application/json\r\n"
    };
    stream
        .write_all(
            format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\n{content_type}Content-Length: {}\r\nConnection: close\r\n\r\n",body.len())
                .as_bytes(),
        )
        .await
        .map_err(|_| Reading::Unavailable)?;
    stream
        .write_all(body)
        .await
        .map_err(|_| Reading::Unavailable)?;
    Ok(BufReader::new(stream))
}

async fn get<T: serde::de::DeserializeOwned>(socket: &str, path: &str) -> Result<T, Reading> {
    let response = request(socket, "GET", path).await?;
    match response.status {
        200 => serde_json::from_slice(&response.body).map_err(|_| Reading::Unavailable),
        401 | 403 => Err(Reading::Denied),
        _ => Err(Reading::Unavailable),
    }
}

async fn list(socket: &str) -> Result<Vec<Container>, Reading> {
    let mut containers: Vec<_> = get::<Vec<Summary>>(socket, "/containers/json?all=1")
        .await?
        .into_iter()
        .map(Container::from)
        .collect();
    containers.sort_by(|a, b| a.id.cmp(&b.id));
    control::mark_protected(&mut containers);
    service::mark(&mut containers);
    Ok(containers)
}

async fn read(socket: &str, previous: Option<&Inventory>) -> Result<Option<Inventory>, Reading> {
    let containers = list(socket).await?;
    if previous.is_some_and(|p| p.containers == containers) {
        return Ok(None);
    }
    let (mut images, volumes, mut networks) = tokio::try_join!(
        get::<Vec<Image>>(socket, "/images/json"),
        get::<VolumeList>(socket, "/volumes"),
        get::<Vec<Network>>(socket, "/networks")
    )?;
    let mut volumes = volumes.volumes.unwrap_or_default();
    let now = crate::time::Utc::now();
    for volume in &mut volumes {
        if !cleanup::stable_creation_time(volume, now) {
            volume.created_at = None;
        }
    }
    images.sort_by(|a, b| a.id.cmp(&b.id));
    volumes.sort_by(|a, b| a.name.cmp(&b.name));
    networks.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Some(Inventory {
        checking_updates: false,
        containers,
        images,
        volumes,
        networks,
    }))
}

impl Inventory {
    fn clear_updates(&mut self) {
        self.checking_updates = false;
        for container in &mut self.containers {
            container.update = None;
        }
    }
}

impl Reading {
    fn bounded(mut self, limit: usize) -> Self {
        let fits =
            |reading: &Self| serde_json::to_vec(reading).is_ok_and(|data| data.len() <= limit);
        if !fits(&self) {
            if let Self::Ready { inventory } = &mut self {
                inventory.clear_updates();
            }
            if !fits(&self) {
                return Self::TooLarge;
            }
        }
        self
    }
}

pub async fn report(
    client: Arc<HubClient>,
    mut watching: watch::Receiver<Option<bool>>,
    mut refreshes: mpsc::Receiver<oneshot::Sender<()>>,
    check: Arc<tokio::sync::Notify>,
) {
    let mut checks = updates::Checks::start();
    let mut jobs = tokio::task::JoinSet::new();
    let mut previous = None;
    let mut full = Instant::now();
    let mut next = full;
    let mut requested = false;
    loop {
        let active = *watching.borrow_and_update();
        let Some(visible) = active.filter(|_| allowed()) else {
            requested = false;
            jobs = tokio::task::JoinSet::new();
            checks = updates::Checks::start();
            previous = None;
            full = Instant::now();
            next = full;
            if watching.changed().await.is_err() {
                return;
            }
            continue;
        };
        let due = if visible { next.min(full) } else { full };
        let mut completed = false;
        let refresh = tokio::select! {
            result=jobs.join_next(), if !jobs.is_empty()=>{
                completed = true;
                if let Some(Ok(updated)) = result {
                    checks = updated;
                }
                full=Instant::now();
                None
            },
            ()=check.notified(), if jobs.is_empty()=>{requested=true; full=Instant::now(); None},
            ()=tokio::time::sleep_until(due)=>None,
            request=refreshes.recv()=>match request {Some(done)=>Some(done),None=>return},
            changed=watching.changed()=>{
                if changed.is_err(){return}
                next=Instant::now();
                continue;
            },
        };
        if !allowed() {
            continue;
        }
        let cached = if refresh.is_none() && Instant::now() < full {
            previous.as_ref()
        } else {
            None
        };
        if cached.is_none() {
            service::recover().await;
        }
        let result = tokio::time::timeout(Duration::from_secs(20), async {
            let path = socket().await?;
            read(&path, cached)
                .await
                .map(|inventory| inventory.map(|i| (path, i)))
        })
        .await
        .unwrap_or(Err(Reading::Unavailable));
        next = Instant::now() + VISIBLE_INTERVAL;
        let reading = match result {
            Ok(Some((path, mut inventory))) => {
                checks.prepare(
                    path,
                    &mut inventory,
                    std::mem::take(&mut requested),
                    completed,
                    &mut jobs,
                );
                Some(Reading::Ready { inventory })
            }
            Ok(None) => None,
            Err(problem) => Some(problem),
        };
        if let Some(reading) = reading.filter(|_| allowed()) {
            let reading = reading.bounded(2_000_000);
            previous = None;
            full = Instant::now() + FULL_INTERVAL;
            if client
                .call(AgentRequest::ReportContainers {
                    reading: reading.clone(),
                })
                .await
                .is_ok()
                && let Reading::Ready { mut inventory } = reading
            {
                inventory.clear_updates();
                previous = Some(inventory);
            }
        }
        if let Some(done) = refresh {
            let _ = done.send(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::AsyncBufReadExt;

    #[test]
    fn finds_orbstack_when_docker_desktop_is_absent() {
        let home = crate::test_support::Sandbox::new();
        assert_eq!(desktop_socket(&home.path("user")), None);
        std::fs::create_dir_all(home.path("user/.orbstack/run")).unwrap();
        let path = home.path("user/.orbstack/run/docker.sock");
        std::fs::File::create(&path).unwrap();
        assert_eq!(desktop_socket(&home.path("user")), Some(path));
    }

    #[test]
    fn extracts_only_the_exit_code_from_the_status() {
        let row = serde_json::from_value::<Summary>(json!({
            "Id": "c",
            "Names": ["/example"],
            "Image": "web",
            "ImageID": "i",
            "State": "exited",
            "Created": 1,
            "Status": "Exited (0) 15 seconds ago"
        }))
        .unwrap();
        assert_eq!(Container::from(row).exit_code, Some(0));
    }

    #[tokio::test]
    async fn reads_only_local_inventory_and_reuses_resources_for_unchanged_containers() {
        let dir = std::env::temp_dir().join(format!("ff-{}.sock", std::process::id()));
        let listener = tokio::net::UnixListener::bind(&dir).unwrap();
        let server = tokio::spawn(async move {
            for n in 0..5 {
                let (stream, _) = listener.accept().await.unwrap();
                let mut socket = BufReader::new(stream);
                let mut line = String::new();
                socket.read_line(&mut line).await.unwrap();
                let body = match line.split_whitespace().nth(1).unwrap() {
                    "/containers/json?all=1" => json!([{
                        "Id": "c1",
                        "Names": ["/photos-web-1"],
                        "State": "running",
                        "Status": format!("Up {n} minutes (unhealthy)"),
                        "Image": "web:1",
                        "ImageID": "i",
                        "Created": 2,
                        "Ports": [{"PrivatePort": 80, "PublicPort": 8080, "Type": "tcp"}],
                        "Labels": {
                            "com.docker.compose.project": "photos",
                            "com.docker.compose.service": "web",
                            "other": "private"
                        },
                        "Command": "private",
                        "Env": ["private"],
                        "NetworkSettings": {"Networks": {"internal": {"IPAMConfig": "private"}}},
                        "Mounts": [
                            {"Type": "bind", "Source": "/private", "Name": "private"},
                            {"Type": "volume", "Source": "/private", "Name": "files"}
                        ]
                    }]),
                    "/images/json" => json!([{
                        "Id": "i", "RepoTags": ["web:1"], "Created": -62135596800_i64,
                        "Size": 1024, "Labels": {"private": "private"}
                    }]),
                    "/volumes" => json!({"Volumes": [{
                        "Name": "files", "Mountpoint": "/private", "Driver": "local"
                    }]}),
                    "/networks" => json!([{
                        "Id": "n", "Name": "internal",
                        "Driver": "bridge", "Options": {"private": "private"}
                    }]),
                    _ => panic!(),
                }
                .to_string();
                while !line.is_empty() {
                    line.clear();
                    socket.read_line(&mut line).await.unwrap();
                    if line == "\r\n" {
                        break;
                    }
                }
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });
        let socket = dir.to_str().unwrap();
        let inventory = read(socket, None).await.ok().flatten().unwrap();
        assert!(
            !serde_json::to_string(&inventory)
                .unwrap()
                .contains("private")
        );
        let c = &inventory.containers[0];
        assert_eq!(inventory.images[0].created, -62135596800);
        assert_eq!(c.name, "photos-web-1");
        assert_eq!(c.project.as_deref(), Some("photos"));
        assert_eq!(c.health.as_deref(), Some("unhealthy"));
        assert_eq!(c.volumes, ["files"]);
        assert_eq!(c.networks, ["internal"]);
        assert_eq!(c.ports, ["8080 → 80/tcp"]);
        assert!(matches!(read(socket, Some(&inventory)).await, Ok(None)));
        server.await.unwrap();
        std::fs::remove_file(dir).unwrap();
    }
}
