use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;

use super::{Inventory, get, request};
use crate::config::config_directory;
use crate::files::replace_private;
use crate::policy::{load_policy, lock_policy};
use crate::protocol::Tier;
use crate::time::Utc;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Available,
    Current,
    Pinned,
    Local,
    Unverified,
    SignIn,
    RateLimited,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Check {
    status: Status,
    checked_at: Utc,
    managed_by: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct LocalImage {
    repo_digests: Option<Vec<String>>,
    descriptor: Option<Descriptor>,
    identity: Option<Identity>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Identity {
    build: Option<Vec<serde::de::IgnoredAny>>,
    pull: Option<Vec<Pull>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Pull {
    repository: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Info {
    driver_status: Vec<[String; 2]>,
}

#[derive(Default)]
struct Batch {
    looked_up: bool,
    tags: BTreeMap<String, Result<String, Status>>,
    classic: Option<bool>,
}

impl Batch {
    async fn digests<'a>(
        &mut self,
        path: &str,
        local: &'a LocalImage,
        repo: &str,
    ) -> Result<Vec<&'a str>, Status> {
        let mut digests: Vec<_> = local
            .repo_digests
            .iter()
            .flatten()
            .filter_map(|entry| entry.rsplit_once('@'))
            .filter(|(r, d)| repository(r) == repo && valid_digest(d))
            .map(|(_, d)| d)
            .collect();
        self.verify_source(path, local, repo).await?;
        if digests.is_empty()
            && local.identity.is_some()
            && let Some(descriptor) = &local.descriptor
            && valid_digest(&descriptor.digest)
        {
            digests.push(&descriptor.digest);
        }
        if digests.is_empty() {
            return Err(Status::Unverified);
        }
        Ok(digests)
    }

    async fn verify_source(
        &mut self,
        path: &str,
        image: &LocalImage,
        repo: &str,
    ) -> Result<(), Status> {
        if let Some(identity) = &image.identity {
            if identity
                .build
                .as_ref()
                .is_some_and(|build| !build.is_empty())
            {
                return Err(Status::Local);
            }
            if identity
                .pull
                .iter()
                .flatten()
                .any(|pull| repository(&pull.repository) == repo)
            {
                return Ok(());
            }
            return Err(Status::Unverified);
        }
        let classic = match self.classic {
            Some(value) => value,
            None => {
                let info: Info = get(path, "/info").await.map_err(|_| Status::Unavailable)?;
                let value = !info
                    .driver_status
                    .iter()
                    .flatten()
                    .any(|value| value == "io.containerd.snapshotter.v1");
                self.classic = Some(value);
                value
            }
        };
        if classic {
            Ok(())
        } else {
            Err(Status::Unverified)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Distribution {
    descriptor: Descriptor,
}

#[derive(Deserialize)]
struct Descriptor {
    digest: String,
}

pub(super) fn valid_digest(value: &str) -> bool {
    value
        .strip_prefix("sha256:")
        .is_some_and(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn repository(name: &str) -> String {
    let name = name
        .strip_prefix("index.docker.io/")
        .or_else(|| name.strip_prefix("docker.io/"))
        .unwrap_or(name);
    match name.split_once('/') {
        None => format!("docker.io/library/{name}"),
        Some((prefix, _)) if prefix.contains(['.', ':']) || prefix == "localhost" => {
            name.to_owned()
        }
        _ => format!("docker.io/{name}"),
    }
}

fn tag(image: &str) -> Result<(String, String), Status> {
    if image.contains('@') || valid_digest(image) {
        return Err(Status::Pinned);
    }
    if image.is_empty()
        || image.len() > 512
        || image.split('/').any(|p| matches!(p, "" | "." | ".."))
        || !image
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/:[]".contains(&b))
    {
        return Err(Status::Unavailable);
    }
    let (name, tag) = match image.rsplit_once(':') {
        Some((name, tag)) if !tag.contains('/') => (name, tag),
        _ => (image, "latest"),
    };
    if name.is_empty() || tag.is_empty() {
        return Err(Status::Unavailable);
    }
    let repo = repository(name);
    let reference = format!("{repo}:{tag}");
    Ok((repo, reference))
}

fn failure(status: u16, body: &[u8]) -> Status {
    let message = String::from_utf8_lossy(body).to_ascii_lowercase();
    if status == 429 || message.contains("toomanyrequests") || message.contains("rate limit") {
        Status::RateLimited
    } else if matches!(status, 401 | 403)
        || message.contains("unauthorized")
        || message.contains("authentication required")
        || message.contains("access denied")
    {
        Status::SignIn
    } else {
        Status::Unavailable
    }
}

async fn remote_digest(socket: &str, reference: &str) -> Result<String, Status> {
    let response = request(socket, "GET", &format!("/distribution/{reference}/json"))
        .await
        .map_err(|_| Status::Unavailable)?;
    if response.status != 200 {
        return Err(failure(response.status, &response.body));
    }
    serde_json::from_slice::<Distribution>(&response.body)
        .ok()
        .map(|d| d.descriptor.digest)
        .filter(|d| valid_digest(d))
        .ok_or(Status::Unavailable)
}

fn allowed() -> bool {
    load_policy().is_ok_and(|p| p.allows(Tier::Containers) && p.allows(Tier::ContainerControl))
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
struct Image {
    name: String,
    id: String,
    container: Option<String>,
}

impl From<&super::Container> for Image {
    fn from(c: &super::Container) -> Self {
        Self {
            name: c.image.clone(),
            id: c.image_id.clone(),
            container: valid_digest(&c.image).then(|| c.id.clone()),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Inspection {
    config: Config,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Config {
    image: String,
    labels: Option<super::Compose>,
}

fn original_tag<'a>(image: &'a str, id: &str, labels: Option<&'a super::Compose>) -> &'a str {
    if image == id
        && let Some(labels) = labels
        && labels.project.is_some()
        && labels.service.is_some()
        && let Some(source) = labels.source.as_deref()
    {
        return source;
    }
    image
}

pub(super) fn service_tag(image: &str) -> Result<(String, String), &'static str> {
    tag(image).map_err(|_| "This image has no tag to update.")
}

pub(super) async fn source(
    path: &str,
    image: &serde_json::Value,
    repo: &str,
) -> Result<(), &'static str> {
    let local = serde_json::from_value(image.clone())
        .map_err(|_| "Docker couldn't read the image origin.")?;
    Batch::default()
        .digests(path, &local, repo)
        .await
        .map(|_| ())
        .map_err(|_| "Docker can't confirm where this image came from.")
}

pub(super) fn target_digests() -> BTreeSet<String> {
    Checks::load(&state_path())
        .targets
        .into_iter()
        .map(|(_, _, digest)| digest)
        .collect()
}

pub(super) fn latest(repository: &str, reference: &str, id: &str) -> Result<String, &'static str> {
    let checks = Checks::load(&state_path());
    let registry = repository.split('/').next().unwrap_or_default();
    if checks
        .limited
        .get(registry)
        .is_some_and(|until| *until > Utc::now())
    {
        return Err("The registry has paused image checks. Try again later.");
    }
    checks
        .targets
        .into_iter()
        .find(|(image, tag, digest)| image.id == id && tag == reference && valid_digest(digest))
        .map(|(_, _, digest)| digest)
        .ok_or("Check for image updates again before reviewing this service.")
}

impl Image {
    async fn reference(&self, path: &str) -> Result<(String, String), Status> {
        if !valid_digest(&self.id) {
            return Err(Status::Unavailable);
        }
        let Some(container) = &self.container else {
            return tag(&self.name);
        };
        if container.len() != 64 || !container.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Status::Unavailable);
        }
        let inspection: Inspection = get(path, &format!("/containers/{container}/json"))
            .await
            .map_err(|_| Status::Unavailable)?;
        tag(original_tag(
            &inspection.config.image,
            &self.id,
            inspection.config.labels.as_ref(),
        ))
    }
}

fn state_path() -> String {
    crate::paths::join(&config_directory(), "container-updates.json")
}

pub fn clear() {
    let _ = std::fs::remove_file(state_path());
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Checks {
    results: Vec<(Image, Status, Utc)>,
    #[serde(default)]
    targets: Vec<(Image, String, String)>,
    limited: BTreeMap<String, Utc>,
    last_lookup: Option<Utc>,
    #[serde(skip)]
    stored: bool,
}

fn due(at: Utc, now: Utc, requested: bool) -> bool {
    let interval = if requested { 10 * MINUTE } else { DAY };
    now.millis() - at.millis() >= interval
}

impl Checks {
    fn load(file: &str) -> Self {
        std::fs::read(file)
            .ok()
            .and_then(|data| serde_json::from_slice::<Self>(&data).ok())
            .map(|checks| Self {
                stored: true,
                ..checks
            })
            .unwrap_or_default()
    }

    pub(super) fn start() -> Self {
        if allowed() {
            Self::load(&state_path())
        } else {
            clear();
            Self::default()
        }
    }

    fn cleared(&self, file: &str) -> bool {
        self.stored && !std::path::Path::new(file).exists()
    }

    fn store(&mut self, file: &str) -> bool {
        if self.cleared(file) {
            return false;
        }
        let Ok(data) = serde_json::to_vec(self) else {
            return false;
        };
        if replace_private(file, &data).is_err() {
            return false;
        }
        self.stored = true;
        true
    }

    fn save(&mut self) -> bool {
        let Ok(_lock) = lock_policy() else {
            return false;
        };
        allowed() && self.store(&state_path())
    }

    fn record(&mut self, image: Image, status: Status) {
        if status != Status::Available {
            self.targets.retain(|(key, _, _)| key != &image);
        }
        self.results.retain(|(key, _, _)| key != &image);
        self.results.push((image, status, Utc::now()));
    }

    fn pending(&mut self, inventory: &mut Inventory, requested: bool, now: Utc) -> Vec<Image> {
        let mut images: BTreeSet<_> = inventory.containers.iter().map(Image::from).collect();
        self.targets.retain(|(image, _, _)| images.contains(image));
        self.results.retain(|(image, _, _)| images.contains(image));
        self.limited.retain(|_, until| *until > now);
        let mut results = BTreeMap::new();
        for (image, status, at) in &self.results {
            results.insert(image, (*status, *at));
            if !due(*at, now, requested) {
                images.remove(image);
            }
        }
        for c in &mut inventory.containers {
            if let Some((status, at)) = results.get(&Image::from(&*c)) {
                c.update = Some(Check {
                    status: *status,
                    checked_at: *at,
                    managed_by: c.manager.clone(),
                });
            }
        }
        if !requested
            && self.last_lookup.is_some_and(|at| {
                now.millis() - at.millis() < super::FULL_INTERVAL.as_millis() as i64
            })
        {
            return Vec::new();
        }
        let mut pending: Vec<_> = images.into_iter().collect();
        pending.sort_by_key(|image| results.get(image).map(|(_, at)| *at));
        pending
    }

    pub(super) fn prepare(
        &mut self,
        path: String,
        inventory: &mut Inventory,
        requested: bool,
        completed: bool,
        jobs: &mut JoinSet<Self>,
    ) {
        if !allowed() {
            *jobs = JoinSet::new();
            *self = Self::default();
            clear();
            return;
        }
        if self.cleared(&state_path()) {
            *jobs = JoinSet::new();
            *self = Self::default();
        }
        let previous = (self.results.len(), self.limited.len());
        let pending = self.pending(inventory, requested, Utc::now());
        if jobs.is_empty() && previous != (self.results.len(), self.limited.len()) {
            self.save();
        }
        if !completed && jobs.is_empty() && !pending.is_empty() {
            let mut checks = self.clone();
            jobs.spawn(async move {
                checks
                    .run(&path, pending, requested, allowed, Self::save)
                    .await;
                checks
            });
        }
        inventory.checking_updates = !jobs.is_empty();
    }

    async fn run(
        &mut self,
        path: &str,
        images: Vec<Image>,
        requested: bool,
        permitted: fn() -> bool,
        save: impl Fn(&mut Self) -> bool,
    ) {
        let mut batch = Batch::default();
        for image in images {
            if !permitted() {
                return;
            }
            let result = tokio::time::timeout(
                Duration::from_secs(15),
                self.check(path, &image, &mut batch, &save),
            )
            .await;
            let status = match result {
                Ok(Ok(true)) => Status::Available,
                Ok(Ok(false)) => Status::Current,
                Ok(Err(Status::RateLimited)) if !requested && !batch.looked_up => continue,
                Ok(Err(status)) => status,
                Err(_) => Status::Unavailable,
            };
            self.record(image, status);
            if batch.looked_up && !requested {
                break;
            }
        }
        save(self);
    }

    async fn check(
        &mut self,
        path: &str,
        image: &Image,
        batch: &mut Batch,
        reserve: impl FnOnce(&mut Self) -> bool,
    ) -> Result<bool, Status> {
        let (repo, reference) = image.reference(path).await?;
        let id = &image.id;
        let local: LocalImage = get(path, &format!("/images/{id}/json"))
            .await
            .map_err(|_| Status::Unavailable)?;
        let digests = batch.digests(path, &local, &repo).await?;
        if !batch.tags.contains_key(&reference) {
            let registry = repo.split('/').next().unwrap();
            if self
                .limited
                .get(registry)
                .is_some_and(|until| *until > Utc::now())
            {
                return Err(Status::RateLimited);
            }
            batch.looked_up = true;
            self.last_lookup = Some(Utc::now());
            if !reserve(self) {
                return Err(Status::Unavailable);
            }
            let digest = remote_digest(path, &reference).await;
            if digest == Err(Status::RateLimited) {
                self.limited.insert(
                    registry.to_owned(),
                    Utc::from_millis(Utc::now().millis() + HOUR),
                );
            }
            batch.tags.insert(reference.clone(), digest);
        }
        let remote = batch.tags[&reference].as_ref().map_err(|s| *s)?;
        self.targets.retain(|(key, _, _)| key != image);
        if !digests.contains(&remote.as_str()) {
            self.targets
                .push((image.clone(), reference, remote.clone()));
        }
        Ok(!digests.contains(&remote.as_str()))
    }
}

pub(super) fn manager(labels: &super::Compose) -> Option<String> {
    let yes = |v: &Option<String>| {
        v.as_deref()
            .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    };
    match (
        yes(&labels.arcane),
        yes(&labels.watchtower) && !yes(&labels.monitor_only),
    ) {
        (true, true) => Some("Arcane and Watchtower"),
        (true, false) => Some("Arcane"),
        (false, true) => Some("Watchtower"),
        _ => None,
    }
    .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn digest(value: &str) -> String {
        format!("sha256:{}", value.repeat(64))
    }

    #[test]
    fn automatic_checks_wait_a_day_and_manual_checks_wait_ten_minutes() {
        assert!(!due(Utc::EPOCH, Utc::from_millis(DAY - 1), false));
        assert!(due(Utc::EPOCH, Utc::from_millis(DAY), false));
        assert!(!due(Utc::EPOCH, Utc::from_millis(599_999), true));
        assert!(due(Utc::EPOCH, Utc::from_millis(600_000), true));
    }

    #[test]
    fn keeps_the_base_inventory_if_update_details_exceed_the_limit() {
        let mut container = super::super::Container::from(serde_json::from_value::<super::super::Summary>(json!({
            "Id":"c", "Names":["/web"], "Image":"web", "ImageID":"i", "Created":1, "State":"running", "Status":"Up"
        })).unwrap());
        container.update = Some(Check {
            status: Status::Current,
            checked_at: Utc::EPOCH,
            managed_by: None,
        });
        let reading = super::super::Reading::Ready {
            inventory: Inventory {
                image_bytes: None,
                checking_updates: true,
                containers: vec![container],
                images: vec![],
                volumes: vec![],
                networks: vec![],
            },
        };
        let size = serde_json::to_vec(&reading).unwrap().len();
        assert!(
            matches!(reading.clone().bounded(size-1), super::super::Reading::Ready { inventory } if !inventory.checking_updates && inventory.containers[0].update.is_none())
        );
        assert!(matches!(
            reading.bounded(1),
            super::super::Reading::TooLarge
        ));
    }

    #[test]
    fn references_distinguish_ports_tags_and_pins() {
        for (image, expected) in [
            ("nginx", "docker.io/library/nginx:latest"),
            (
                "index.docker.io/library/nginx:alpine",
                "docker.io/library/nginx:alpine",
            ),
            ("acme/site", "docker.io/acme/site:latest"),
            ("registry:5000/team/site", "registry:5000/team/site:latest"),
            (
                "localhost:5000/team/site:dev",
                "localhost:5000/team/site:dev",
            ),
        ] {
            assert_eq!(tag(image).unwrap().1, expected);
        }
        assert_eq!(tag(&format!("a@{}", digest("a"))), Err(Status::Pinned));
        for name in ["", "../site", "repo?tag", "bad\r\n", "a/b:"] {
            assert_eq!(tag(name), Err(Status::Unavailable));
        }
    }

    #[test]
    fn distinguishes_update_managers_from_monitoring() {
        let labels = |value| serde_json::from_value(value).unwrap();
        assert_eq!(
            manager(&labels(json!({"com.getarcaneapp.arcane.updater":"true"}))).as_deref(),
            Some("Arcane")
        );
        assert_eq!(
            manager(&labels(
                json!({"com.centurylinklabs.watchtower.enable":"1"})
            ))
            .as_deref(),
            Some("Watchtower")
        );
        assert_eq!(
            manager(&labels(
                json!({"com.centurylinklabs.watchtower.enable":"true","com.centurylinklabs.watchtower.monitor-only":"true"})
            )),
            None
        );
    }

    async fn respond(socket: &tokio::net::UnixListener, url: &str, body: serde_json::Value) {
        let (stream, _) = socket.accept().await.unwrap();
        answer(stream, url, body).await;
    }

    async fn answer(stream: tokio::net::UnixStream, url: &str, body: serde_json::Value) {
        let mut conn = BufReader::new(stream);
        let mut line = String::new();
        conn.read_line(&mut line).await.unwrap();
        assert_eq!(line, format!("GET {url} HTTP/1.1\r\n"));
        let text = body.to_string();
        conn.write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{text}",
                text.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn automatic_checks_share_a_limit_across_restarts_and_manual_checks_reuse_fresh_results()
    {
        let dir = crate::test_support::Sandbox::new();
        let file = dir.path("checks.json");
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let images = [
            ("a", "built"),
            ("b", "first"),
            ("c", "second"),
            ("d", "third"),
        ];
        let mut inventory = Inventory {
            image_bytes: None,
            checking_updates: false,
            containers: images.iter().map(|(id, name)| {
                super::super::Container::from(serde_json::from_value::<super::super::Summary>(json!({
                    "Id":id, "Names":[name], "Image":name, "ImageID":digest(id), "Created":1, "State":"running", "Status":"Up"
                })).unwrap())
            }).collect(),
            images: vec![], volumes: vec![], networks: vec![]
        };
        let server = async {
            for (id, name) in images {
                let repo = format!("docker.io/library/{name}");
                let identity = if name == "built" {
                    json!({"Build":[{}]})
                } else {
                    json!({"Pull":[{"Repository":repo}]})
                };
                let mut requests = vec![(
                    format!("/images/{}/json", digest(id)),
                    json!({"Identity":identity,"RepoDigests":[format!("{name}@{}",digest("a"))]}),
                )];
                if name != "built" {
                    requests.push((
                        format!("/distribution/{repo}:latest/json"),
                        json!({"Descriptor":{"digest":digest("a")}}),
                    ));
                }
                for (url, body) in requests {
                    if url.starts_with("/distribution/") {
                        let (stream, _) = listener.accept().await.unwrap();
                        let reservation = Checks::load(&file);
                        assert!(reservation.last_lookup.is_some());
                        assert!(
                            !reservation
                                .results
                                .iter()
                                .any(|(image, _, _)| image.name == name)
                        );
                        answer(stream, &url, body).await;
                    } else {
                        respond(&listener, &url, body).await;
                    }
                }
            }
        };
        let client = async {
            let mut checks = Checks::load(&file);
            let automatic = checks.pending(&mut inventory, false, Utc::now());
            checks
                .run(&socket, automatic, false, || true, |c| c.store(&file))
                .await;
            assert_eq!(checks.results.len(), 2);
            let mut restarted = Checks::load(&file);
            assert!(
                restarted
                    .pending(&mut inventory, false, Utc::now())
                    .is_empty()
            );
            assert_eq!(
                inventory.containers[0].update.as_ref().unwrap().status,
                Status::Local
            );
            assert_eq!(
                inventory.containers[1].update.as_ref().unwrap().status,
                Status::Current
            );
            for expected in [2, 0] {
                let manual = restarted.pending(&mut inventory, true, Utc::now());
                assert_eq!(manual.len(), expected);
                restarted
                    .run(&socket, manual, true, || true, |c| c.store(&file))
                    .await;
            }
            let mut after = Checks::load(&file);
            let later = Utc::from_millis(Utc::now().millis() + HOUR);
            assert!(after.pending(&mut inventory, false, later).is_empty());
            inventory.containers.pop();
            after.pending(&mut inventory, false, later);
            assert_eq!(after.results.len(), 3);
        };
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(client, server)
        })
        .await;
        std::fs::remove_file(socket).unwrap();
        result.unwrap();
    }

    #[tokio::test]
    async fn automatic_checks_keep_the_last_result_until_registry_backoff_ends() {
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let image = Image {
            name: "app".into(),
            id: digest("a"),
            container: None,
        };
        let mut checks = Checks::default();
        checks
            .results
            .push((image.clone(), Status::Current, Utc::EPOCH));
        checks.limited.insert(
            "docker.io".into(),
            Utc::from_millis(Utc::now().millis() + HOUR),
        );
        let server = async {
            for _ in 0..2 {
                respond(
                    &listener,
                    &format!("/images/{}/json", image.id),
                    json!({
                        "Identity":{"Pull":[{"Repository":"docker.io/library/app"}]},
                        "RepoDigests":[], "Descriptor":{"digest":image.id}
                    }),
                )
                .await;
            }
            respond(
                &listener,
                "/distribution/docker.io/library/app:latest/json",
                json!({"Descriptor":{"digest":digest("b")}}),
            )
            .await;
        };
        let client = async {
            for _ in 0..2 {
                checks
                    .run(
                        &socket,
                        vec![image.clone()],
                        false,
                        || true,
                        |saved| {
                            if saved.last_lookup.is_some() && saved.results[0].1 == Status::Current
                            {
                                assert_eq!(saved.results[0].2, Utc::EPOCH);
                            }
                            true
                        },
                    )
                    .await;
                if checks.limited.remove("docker.io").is_some() {
                    assert_eq!(
                        checks.results,
                        [(image.clone(), Status::Current, Utc::EPOCH)]
                    );
                    assert!(checks.last_lookup.is_none());
                }
            }
            assert_eq!(checks.results[0].1, Status::Available);
            assert_eq!(
                checks.targets,
                [(
                    image.clone(),
                    "docker.io/library/app:latest".into(),
                    digest("b")
                )]
            );
        };
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(client, server)
        })
        .await;
        std::fs::remove_file(socket).unwrap();
        result.unwrap();
    }

    #[test]
    fn a_damaged_cache_starts_empty_and_a_registry_backoff_survives_restart() {
        let dir = crate::test_support::Sandbox::new();
        let path = dir.path("checks.json");
        std::fs::write(&path, b"broken").unwrap();
        let mut checks = Checks::load(&path);
        assert!(checks.results.is_empty());
        let until = Utc::from_millis(Utc::now().millis() + HOUR);
        checks.limited.insert("docker.io".to_owned(), until);
        checks.store(&path);
        let mut running = Checks::load(&path);
        assert_eq!(running.limited["docker.io"], until);
        std::fs::remove_file(&path).unwrap();
        assert!(running.cleared(&path));
        assert!(!running.store(&path));
        assert!(!std::path::Path::new(&path).exists());
    }

    #[tokio::test]
    async fn compares_only_matching_repository_digests_and_reuses_the_tag_lookup() {
        let id = digest("a");
        let local = digest("b");
        let remote = digest("c");
        let container = "d".repeat(64);
        let inspect = format!("/images/{id}/json");
        let repo = "registry.example:5000/site";
        let image = Image {
            name: format!("{repo}:prod"),
            id: id.clone(),
            container: None,
        };
        let pulled = json!({"Pull":[{"Repository":repo}]});
        let requests = [
            (
                inspect.clone(),
                json!({"Identity":{"Build":[{}]}, "RepoDigests":[format!("{repo}@{local}")]}),
            ),
            (
                inspect.clone(),
                json!({"Identity":{"Pull":[{"Repository":"other"}]}, "RepoDigests":[format!("{repo}@{local}")]}),
            ),
            (
                inspect.clone(),
                json!({"RepoDigests":[format!("{repo}@{local}")]}),
            ),
            ("/info".to_owned(), json!({})),
            (
                inspect.clone(),
                json!({"RepoDigests":[format!("{repo}@{local}")]}),
            ),
            (
                "/info".to_owned(),
                json!({"DriverStatus":[["driver-type","io.containerd.snapshotter.v1"]]}),
            ),
            (
                inspect.clone(),
                json!({"RepoDigests":[format!("{repo}@{local}")]}),
            ),
            (
                "/info".to_owned(),
                json!({"DriverStatus":[["Backing Filesystem","extfs"]]}),
            ),
            (
                inspect.clone(),
                json!({"Identity":pulled,"RepoDigests":[format!("other@{remote}")]}),
            ),
            (
                inspect.clone(),
                json!({"RepoDigests":[format!("{repo}@{local}")]}),
            ),
            (
                inspect.clone(),
                json!({"Identity":pulled,"RepoDigests":[format!("other@{remote}"),format!("{repo}@{local}")]}),
            ),
            (
                format!("/distribution/{repo}:prod/json"),
                json!({"Descriptor":{"digest":remote}}),
            ),
            (
                format!("/containers/{container}/json"),
                json!({"Config":{"Image":image.name,"Env":["not returned"]}}),
            ),
            (
                inspect.clone(),
                json!({"Identity":pulled,"RepoDigests":[],"Descriptor":{"digest":id}}),
            ),
            (
                inspect.clone(),
                json!({"Identity":pulled,"RepoDigests":[format!("{repo}@{remote}")],"Descriptor":{"digest":id}}),
            ),
            (
                inspect,
                json!({"RepoDigests":[],"Descriptor":{"digest":id}}),
            ),
        ];
        let path = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let socket = tokio::net::UnixListener::bind(&path).unwrap();
        let server = async {
            for (url, body) in requests {
                respond(&socket, &url, body).await;
            }
        };
        let client = async {
            let mut checks = Checks::default();
            let mut batch = Batch::default();
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| true).await,
                Err(Status::Local)
            );
            for status in [Status::Unverified, Status::Unavailable, Status::Unverified] {
                assert_eq!(
                    checks.check(&path, &image, &mut batch, |_| true).await,
                    Err(status)
                );
            }
            let mut batch = Batch::default();
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| false).await,
                Err(Status::Unavailable)
            );
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| true).await,
                Err(Status::Unverified)
            );
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| false).await,
                Err(Status::Unavailable)
            );
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| true).await,
                Ok(true)
            );
            let moved = Image {
                name: id.clone(),
                id,
                container: Some(container),
            };
            assert_eq!(
                checks.check(&path, &moved, &mut batch, |_| true).await,
                Ok(true)
            );
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| true).await,
                Ok(false)
            );
            assert_eq!(
                checks.check(&path, &image, &mut batch, |_| true).await,
                Err(Status::Unverified)
            );
        };
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(client, server)
        })
        .await;
        std::fs::remove_file(path).unwrap();
        result.unwrap();
    }
}
