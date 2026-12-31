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

use crate::hub::rpc::HubClient;
use crate::policy::load_policy;
use crate::process::run_tool;
use crate::protocol::{AgentRequest, Tier};

pub mod cleanup;
pub mod control;
pub mod logs;
pub mod service;
pub mod updates;
mod usage;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stopped_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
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
            stopped_at: None,
            size: None,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<usage::Origin>,
    #[serde(rename = "RepoDigests", default, skip_serializing)]
    digests: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    held: bool,
    #[serde(alias = "Id")]
    id: String,
    #[serde(alias = "RepoTags")]
    tags: Option<Vec<String>>,
    #[serde(alias = "Created")]
    created: i64,
    #[serde(alias = "Size")]
    size: u64,
}

impl Image {
    fn targeted(&self, targets: &std::collections::BTreeSet<String>) -> bool {
        targets.contains(&self.id)
            || self.digests.iter().flatten().any(|entry| {
                entry
                    .rsplit_once('@')
                    .is_some_and(|(_, digest)| targets.contains(digest))
            })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct VolumeList {
    volumes: Option<Vec<Volume>>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Volume {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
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
        skip_serializing_if = "Option::is_none",
        rename = "imageBytes"
    )]
    image_bytes: Option<u64>,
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

async fn read(
    socket: &str,
    previous: Option<&Inventory>,
    image_cache: &mut usage::ImageCache,
    deadline: Instant,
) -> Result<Option<Inventory>, Reading> {
    let mut containers = list(socket).await?;
    if previous.is_some_and(|p| p.containers == containers) {
        return Ok(None);
    }
    let (resources, (usage, volume_data), _) = tokio::join!(
        async {
            tokio::try_join!(
                get::<Vec<Image>>(socket, "/images/json"),
                get::<VolumeList>(socket, "/volumes"),
                get::<Vec<Network>>(socket, "/networks")
            )
        },
        async {
            let data = usage::read(socket, usage::CONTAINERS).await;
            let volumes = if data.as_ref().is_some_and(|data| data["Volumes"].is_array()) {
                None
            } else {
                usage::read(socket, usage::VOLUMES).await
            };
            (data, volumes)
        },
        tokio::time::timeout(
            Duration::from_secs(3),
            cleanup::stopped_times(socket, &mut containers)
        )
    );
    let (mut images, volumes, mut networks) = resources?;
    let held = service::held_images();
    let targets = updates::target_digests();
    for image in &mut images {
        image.held =
            image.targeted(&targets) || held.as_ref().map_or(true, |ids| ids.contains(&image.id));
    }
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
    let mut inventory = Inventory {
        image_bytes: None,
        checking_updates: false,
        containers,
        images,
        volumes,
        networks,
    };
    let containers = usage.unwrap_or_default();
    usage::measure(
        &mut inventory,
        &containers,
        volume_data.as_ref().unwrap_or(&containers),
    );
    let _ = tokio::time::timeout_at(
        deadline,
        image_cache.update(socket, &mut inventory, &containers),
    )
    .await;
    Ok(Some(inventory))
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

pub enum Refresh {
    AfterCleanup,
    Now(oneshot::Sender<()>),
}

pub async fn report(
    client: Arc<HubClient>,
    mut watching: watch::Receiver<Option<bool>>,
    mut refreshes: mpsc::Receiver<Refresh>,
    check: Arc<tokio::sync::Notify>,
) {
    let mut checks = updates::Checks::start();
    let mut jobs = tokio::task::JoinSet::new();
    let mut previous = None;
    let mut image_cache = usage::ImageCache::default();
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
            image_cache = usage::ImageCache::default();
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
            request=refreshes.recv()=>match request {
                Some(Refresh::AfterCleanup)=>{
                    full = Instant::now() + Duration::from_millis(500);
                    continue;
                }
                Some(Refresh::Now(done))=>Some(done),
                None=>return
            },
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
        let deadline = Instant::now() + Duration::from_secs(19);
        let result = tokio::time::timeout(Duration::from_secs(20), async {
            let path = socket().await?;
            read(&path, cached, &mut image_cache, deadline)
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
            full = Instant::now() + FULL_INTERVAL;
            previous = None;
            if client
                .call(AgentRequest::ReportContainers {
                    reading: reading.clone(),
                })
                .await
                .is_ok()
                && let Reading::Ready { mut inventory } = reading
            {
                inventory.clear_updates();
                for c in &mut inventory.containers {
                    c.size = None;
                    c.stopped_at = None;
                }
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
    fn pulled_service_targets_are_reserved_before_a_recovery_journal_exists() {
        let image: Image = serde_json::from_value(json!({"Id":"local","Created":1,"Size":123,
            "RepoDigests":["example/app@remote"]}))
        .unwrap();
        assert!(image.targeted(&["remote".into()].into()));
        assert!(!image.targeted(&["other".into()].into()));
        assert!(
            serde_json::to_value(image)
                .unwrap()
                .get("RepoDigests")
                .is_none()
        );
    }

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
            let mut reports = 0;
            let mut identities = 0;
            let mut inventories = 0;
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let mut socket = BufReader::new(stream);
                let mut line = String::new();
                socket.read_line(&mut line).await.unwrap();
                let body = match line.split_whitespace().nth(1).unwrap() {
                    "/containers/json?all=1" => {
                        inventories += 1;
                        json!([{
                        "Id": "c1",
                        "Names": ["/photos-web-1"],
                        "State": "running",
                        "Status": format!("Up {inventories} minutes (unhealthy)"),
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
                    }])}
                    usage::CONTAINERS => json!({"Containers":[{"Id":"c1"}]}),
                    usage::VOLUMES => json!({"Volumes":[{"Name":"files","UsageData":{"Size":if inventories == 1 {101} else {209}}}]}),
                    usage::IDENTITIES => {
                        identities += 1;
                        assert!(matches!(inventories, 1 | 4));
                        if inventories == 1 {
                            json!([
                                {"Id":"i","RepoDigests":["example/web@sha256:i"],"Manifests":[
                                    {"Kind":"image","Available":true,"ImageData":{"Identity":{"Build":[{"Ref":"private"}]}}}
                                ]},
                                {"Id":"p","Manifests":[
                                    {"Kind":"image","Available":true,"ImageData":{"Identity":{"Pull":[{"Repository":"private"}]}}}
                                ]}
                            ])
                        } else {
                            json!([{"Id":"j","RepoDigests":["example/web@sha256:j"]},{"Id":"p","RepoDigests":[]}])
                        }
                    }
                    usage::IMAGES => {
                        reports += 1;
                        assert!(matches!(inventories, 1 | 4));
                        json!({"LayersSize":reports * 900,"Images":[{"Id": if inventories == 1 {"i"} else {"j"}},{"Id":"p"}]})
                    }
                    "/images/json" => json!([{
                        "Id": if inventories < 4 {"i"} else {"j"}, "RepoTags": ["web:1"], "Created": -62135596800_i64,
                        "Size": 1024, "Labels": {"private": "private"}
                    }, {"Id":"p","Created":1,"Size":512}]),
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
                if reports == 2 && identities == 2 {
                    break (reports, identities);
                }
            }
        });
        let socket = dir.to_str().unwrap();
        let mut cache = usage::ImageCache::default();
        let deadline = Instant::now() + Duration::from_secs(19);
        let mut inventory = read(socket, None, &mut cache, deadline)
            .await
            .ok()
            .flatten()
            .unwrap();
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
        assert_eq!(inventory.image_bytes, Some(900));
        assert_eq!(inventory.images[0].origin, Some(usage::Origin::Built));
        assert_eq!(inventory.images[1].origin, Some(usage::Origin::Registry));
        assert_eq!(c.size, Some(0));
        assert_eq!(inventory.volumes[0].size, Some(101));
        inventory.containers[0].size = None;
        assert!(matches!(
            read(socket, Some(&inventory), &mut cache, deadline).await,
            Ok(None)
        ));
        let cached = read(socket, None, &mut cache, deadline)
            .await
            .ok()
            .flatten()
            .unwrap();
        assert_eq!(cached.image_bytes, Some(900));
        assert_eq!(cached.images[1].origin, Some(usage::Origin::Registry));
        assert_eq!(cached.volumes[0].size, Some(209));
        let fresh = read(socket, None, &mut cache, deadline)
            .await
            .ok()
            .flatten()
            .unwrap();
        assert_eq!(fresh.image_bytes, Some(1800));
        assert_eq!(fresh.images[0].origin, None);
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), server)
                .await
                .unwrap()
                .unwrap(),
            (2, 2)
        );
        std::fs::remove_file(dir).unwrap();
    }
}
