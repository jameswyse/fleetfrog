use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{BLOCKED, CHANGED, Container, Definition, Result, Review, State, docker};

const STORE: &str =
    "Couldn't save the service update on the machine. Check the agent's data folder.";

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Phase {
    Stage,
    Swap,
    Starting,
    Failed,
    Restore,
    Restart,
    Commit,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Journal {
    pub daemon: String,
    pub review: Review,
    pub phase: Phase,
    pub token: String,
    pub next: Option<String>,
    pub restart: Value,
    pub tagged: Option<String>,
    #[serde(default)]
    pub moving_tag: bool,
}

fn sync(path: &str) -> Result<()> {
    let parent = Path::new(path).parent().ok_or(STORE)?;
    fs::File::open(parent)
        .and_then(|dir| dir.sync_all())
        .map_err(|_| STORE)
}

impl Journal {
    pub fn new(
        daemon: String,
        review: Review,
        definition: &Definition,
        tagged: Option<String>,
    ) -> Self {
        Self {
            daemon,
            review,
            phase: Phase::Stage,
            token: crate::actions::trash::random_uuid(),
            next: None,
            restart: definition.restart.clone(),
            tagged,
            moving_tag: false,
        }
    }

    pub fn load(path: &str) -> Result<Option<Self>> {
        let data = match fs::read(path) {
            Ok(data) => data,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORE),
        };
        let entry: Self = serde_json::from_slice(&data).map_err(|_| STORE)?;
        docker::id(&entry.review.id)?;
        docker::name(&entry.review.name)?;
        docker::name(&entry.token)?;
        if entry.phase != Phase::Stage {
            entry.candidate()?;
        }
        Ok(Some(entry))
    }

    pub fn candidate(&self) -> Result<&str> {
        let id = docker::id(self.next.as_deref().ok_or(BLOCKED)?)?;
        if id == self.review.id {
            return Err(CHANGED);
        }
        Ok(id)
    }

    pub fn temporary(&self) -> String {
        format!("{}-new-{}", self.review.name, self.token)
    }
    pub fn backup(&self) -> String {
        format!("{}-old-{}", self.review.name, self.token)
    }

    pub fn record(&mut self, path: &str, phase: Phase) -> Result<()> {
        self.phase = phase;
        crate::files::replace_private(path, &serde_json::to_vec(self).map_err(|_| STORE)?)
            .map_err(|_| STORE)?;
        sync(path)
    }

    pub fn clear(&self, path: &str) -> Result<()> {
        fs::remove_file(path).map_err(|_| STORE)?;
        sync(path)
    }

    pub fn mark(&self, containers: &mut [Container]) {
        for c in containers {
            let original = c.id == self.review.id;
            if original || self.next.as_ref() == Some(&c.id) || c.name == self.temporary() {
                c.replacement = Some(match self.phase {
                    Phase::Failed if original => State::Previous,
                    Phase::Failed => State::Failed,
                    _ if super::control::BUSY.try_lock().is_ok() => State::Blocked,
                    _ => State::Updating,
                });
            }
        }
    }
}
