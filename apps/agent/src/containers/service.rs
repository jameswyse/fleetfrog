use serde_json::{Map, Value};

mod definition;
mod docker;
mod files;
mod mounts;

type Object = Map<String, Value>;
type Result<T> = std::result::Result<T, &'static str>;

const INCOMPLETE: &str = "Docker didn't return all the settings needed to update this service.";
const CHANGED: &str = "The service changed. Review it again.";
const TOKEN: &str = "io.fleetfrog.replacement";
const PREVIOUS: &str = "io.fleetfrog.previous-id";
const SOURCE: &str = "io.fleetfrog.image-tag";
const IMAGE: &str = "com.docker.compose.image";

fn text(value: &Value) -> Result<&str> {
    value.as_str().filter(|s| !s.is_empty()).ok_or(INCOMPLETE)
}

fn object(value: &Value) -> Result<&Object> {
    value.as_object().ok_or(INCOMPLETE)
}

fn array(value: &Value) -> Result<&[Value]> {
    if value.is_null() {
        return Ok(&[]);
    }
    value.as_array().map(Vec::as_slice).ok_or(INCOMPLETE)
}

#[cfg(test)]
mod tests;

mod journal;
mod replace;
mod review;

use super::{Container, control, updates};
use definition::Definition;
use docker::{Docker, FAILED};
use journal::{Journal, Phase};
use serde::{Deserialize, Serialize};

pub(super) const BUSY: &str = "Finish the service update before changing this container.";
const CURRENT: &str = "Already up to date";
const BLOCKED: &str =
    "Docker couldn't confirm the service state. Check both containers on the machine.";
const RESTORE: &str = "The new version may have changed shared data. Check the data before restoring the previous version.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum State {
    Updating,
    Previous,
    Failed,
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    id: String,
    name: String,
    tag: String,
    previous: String,
    target: String,
    digest: String,
    settings: String,
    files: files::Files,
    volumes: Vec<String>,
    changes: Vec<String>,
    shared: Vec<String>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Request {
    Inspect { id: String },
    Review { id: String },
    Update { review: Box<Review> },
    Restore { review: Box<Review> },
}

fn path() -> String {
    crate::paths::join(&crate::config::config_directory(), "container-service.json")
}

pub(super) fn held_images() -> Result<Vec<String>> {
    held_images_at(&path())
}

fn held_images_at(file: &str) -> Result<Vec<String>> {
    let Some(entry) = Journal::load(file)? else {
        return Ok(Vec::new());
    };
    let mut images = vec![entry.review.previous, entry.review.target];
    images.extend(entry.tagged);
    Ok(images)
}

pub(super) fn mark(containers: &mut [Container]) {
    let previous: std::collections::HashSet<_> = containers
        .iter()
        .filter_map(|c| c.previous_id.clone())
        .collect();
    let paired: std::collections::HashSet<_> = containers
        .iter()
        .filter(|c| previous.contains(&c.id))
        .map(|c| c.id.clone())
        .collect();
    for c in containers.iter_mut() {
        if paired.contains(&c.id) || c.previous_id.as_ref().is_some_and(|id| paired.contains(id)) {
            c.replacement = Some(State::Blocked);
        }
    }
    match Journal::load(&path()) {
        Ok(None) => (),
        Ok(Some(entry)) => entry.mark(containers),
        Err(_) => {
            for c in containers {
                c.replacement = Some(State::Blocked)
            }
        }
    }
}

pub async fn recover_updates() {
    let file = path();
    loop {
        if let Ok(_lock) = control::BUSY.try_lock()
            && let Ok(Some(mut entry)) = Journal::load(&file)
            && control::check_access().is_ok()
            && let Ok(socket) = super::socket().await
        {
            let _ = entry.recover(&file, Docker(&socket)).await;
        }
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    }
}

pub(super) async fn run(request: Request, outcome: &mut control::Outcome) -> Result<()> {
    control::check_access()?;
    let file = path();
    let socket = super::socket().await.map_err(|_| FAILED)?;
    let docker = Docker(&socket);
    let mut saved = Journal::load(&file)?;
    let name = match request {
        Request::Inspect { id } | Request::Review { id } if saved.is_some() => {
            let entry = saved.take().ok_or(BUSY)?;
            if entry.phase != Phase::Failed || entry.review.id != id {
                return Err(BUSY);
            }
            outcome.review = Some(entry.restore_review(docker).await?);
            return Ok(());
        }
        Request::Restore { review } => {
            let name = review.name.clone();
            let mut entry = saved.take().ok_or(CHANGED)?;
            control::check_access()?;
            crate::audit::write(crate::audit::AuditEntry::ServiceUpdate {
                id: review.id.clone(),
                image: review.previous.clone(),
            });
            entry.approve_restore(&file, docker, *review).await?;
            name
        }
        _ if saved.is_some() => return Err(BUSY),
        Request::Inspect { id } => {
            review::Service::inspect(docker, &id).await?;
            return Ok(());
        }
        Request::Review { id } => {
            let service = review::Service::inspect(docker, &id).await?;
            let digest = service.pull(docker).await?;
            control::check_access()?;
            outcome.review = Some(service.plan(docker, &digest).await?.0);
            return Ok(());
        }
        Request::Update { review } => {
            let name = review.name.clone();
            crate::audit::write(crate::audit::AuditEntry::ServiceUpdate {
                id: review.id.clone(),
                image: review.target.clone(),
            });
            replace::update(&file, docker, *review).await?;
            name
        }
    };
    outcome.changed.push(name);
    Ok(())
}
