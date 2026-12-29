use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};

use super::{Container, get, list, request, socket};
use crate::audit::{self, AuditEntry};
use crate::config::load_policy;
use crate::protocol::Tier;

pub(super) const PROTECTED: &str = "FleetFrog needs this container. Manage it on the machine.";
const CHANGED: &str = "The containers changed. Check the list and try again.";
const UNAVAILABLE: &str = "Couldn't check the containers. Check Docker on the machine.";

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Start,
    Stop,
    Restart,
}

impl Action {
    fn endpoint(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Restart => "restart",
        }
    }

    fn applies(self, state: &str) -> bool {
        match self {
            Self::Start => matches!(state, "created" | "exited"),
            Self::Stop => matches!(state, "running" | "restarting"),
            Self::Restart => state == "running",
        }
    }
}

#[derive(Deserialize, Serialize, Debug, Clone)]
struct Member {
    id: String,
    name: String,
    state: String,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct Change {
    action: Action,
    #[serde(deserialize_with = "Option::deserialize")]
    project: Option<String>,
    members: Vec<Member>,
}

#[derive(Deserialize, Serialize, Default)]
pub struct Outcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) review: Option<super::service::Review>,
    pub(super) changed: Vec<String>,
    pub(crate) problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) unconfirmed: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Inspection {
    size_rw: Option<i64>,
    id: String,
    name: String,
    host_config: HostConfig,
    config: Config,
    state: State,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Config {
    env: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct HostConfig {
    auto_remove: bool,
    network_mode: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct State {
    finished_at: Option<String>,
    status: String,
}

pub(super) fn mark_protected(containers: &mut [Container]) {
    let mut projects = HashSet::new();
    let mounts = std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    let own_id = mounts
        .lines()
        .filter(|line| line.contains(" /etc/hosts "))
        .find_map(|line| {
            line.split("/containers/")
                .nth(1)?
                .split('/')
                .next()
                .filter(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        });
    let unknown_self = own_id.is_none()
        && (Path::new("/.dockerenv").exists() || Path::new("/run/.containerenv").exists());
    for c in containers.iter_mut() {
        c.protected |= unknown_self
            || own_id == Some(c.id.as_str())
            || [
                Some(c.name.as_str()),
                Some(c.image.as_str()),
                c.project.as_deref(),
                c.service.as_deref(),
            ]
            .into_iter()
            .flatten()
            .any(|text| text.to_ascii_lowercase().contains("fleetfrog"));
        if c.protected
            && let Some(project) = &c.project
        {
            projects.insert(project.clone());
        }
    }
    for c in containers {
        c.protected |= c.project.as_ref().is_some_and(|p| projects.contains(p));
    }
}

pub(super) fn check_access() -> Result<(), &'static str> {
    if load_policy().is_ok_and(|p| p.allows(Tier::Containers) && p.allows(Tier::ContainerControl)) {
        Ok(())
    } else {
        Err("Allow container control on the machine first.")
    }
}

fn select(change: &Change, containers: Vec<Container>) -> Result<Vec<Container>, &'static str> {
    let mut targets = Vec::new();
    let single = change.project.is_none();
    if change.members.is_empty()
        || (single && change.members.len() != 1)
        || change.project.as_deref() == Some("")
    {
        return Err(CHANGED);
    }
    let mut members: HashMap<_, _> = change.members.iter().map(|m| (&m.id, m)).collect();
    if members.len() != change.members.len() {
        return Err(CHANGED);
    }
    for container in containers {
        let included = match &change.project {
            None => members.contains_key(&container.id),
            Some(project) => !container.one_off && container.project.as_ref() == Some(project),
        };
        if !included {
            continue;
        }
        let member = members.remove(&container.id).ok_or(CHANGED)?;
        if container.replacement.is_some() {
            return Err(super::service::BUSY);
        }
        if container.protected {
            return Err(PROTECTED);
        }
        if container.id.len() != 64
            || !container.id.bytes().all(|b| b.is_ascii_hexdigit())
            || container.name != member.name
            || container.state != member.state
        {
            return Err(CHANGED);
        }
        if change.action.applies(&container.state) {
            targets.push(container);
        } else if !matches!(
            container.state.as_str(),
            "created" | "exited" | "running" | "restarting"
        ) {
            return Err("Check paused or unavailable containers in Docker first.");
        }
    }
    if !members.is_empty() || targets.is_empty() {
        return Err(CHANGED);
    }
    Ok(targets)
}

async fn inspect(path: &str, c: &Container) -> Result<Inspection, &'static str> {
    let current: Inspection = get(path, &format!("/containers/{}/json", c.id))
        .await
        .map_err(|_| UNAVAILABLE)?;
    verify(c, current)
}

pub(super) async fn stopped_at(
    path: &str,
    c: &Container,
    size: Option<u64>,
) -> Result<String, &'static str> {
    let current = if let Some(bytes) = size {
        let value: Inspection = get(path, &format!("/containers/{}/json?size=1", c.id))
            .await
            .map_err(|_| UNAVAILABLE)?;
        if value.size_rw.and_then(|n| u64::try_from(n).ok()) != Some(bytes) {
            return Err(CHANGED);
        }
        verify(c, value)?
    } else {
        inspect(path, c).await?
    };
    if current.state.status != "exited" {
        return Err(CHANGED);
    }
    current
        .state
        .finished_at
        .filter(|at| !at.is_empty())
        .ok_or(UNAVAILABLE)
}

pub(super) fn check_service(c: &Container, value: &serde_json::Value) -> Result<(), &'static str> {
    if c.protected {
        return Err(PROTECTED);
    }
    verify(
        c,
        serde_json::from_value(value.clone()).map_err(|_| UNAVAILABLE)?,
    )?;
    Ok(())
}

fn verify(c: &Container, current: Inspection) -> Result<Inspection, &'static str> {
    if current.id != c.id || current.name.trim_start_matches('/') != c.name {
        return Err(CHANGED);
    }
    if current.config.env.iter().flatten().any(|entry| {
        entry.starts_with("FLEETFROG_DATABASE_URL=")
            || entry.starts_with("FLEETFROG_WEB_ROOT=")
            || matches!(
                entry.as_str(),
                "POSTGRES_USER=fleetfrog" | "POSTGRES_DB=fleetfrog"
            )
    }) {
        return Err(PROTECTED);
    }
    if current.host_config.auto_remove {
        return Err(
            "Docker automatically deletes this container when it stops. Manage it on the machine.",
        );
    }
    Ok(current)
}

fn batches(
    mut pending: Vec<Container>,
    action: Action,
) -> Result<Vec<Vec<Container>>, &'static str> {
    let mut groups = Vec::new();
    while !pending.is_empty() {
        let names: HashSet<_> = pending
            .iter()
            .flat_map(|c| {
                [Some(c.id.clone()), Some(c.name.clone()), c.service.clone()]
                    .into_iter()
                    .flatten()
            })
            .collect();
        let (ready, rest): (Vec<_>, Vec<_>) = pending
            .into_iter()
            .partition(|c| !c.dependencies.iter().any(|dep| names.contains(dep)));
        if ready.is_empty() {
            return Err(
                "Docker reports circular dependencies. Manage this project on the machine.",
            );
        }
        groups.push(ready);
        pending = rest;
    }
    if action == Action::Stop {
        groups.reverse()
    }
    Ok(groups)
}

async fn change_one(
    path: &str,
    c: Container,
    action: Action,
) -> Result<Option<String>, &'static str> {
    let status = inspect(path, &c).await?.state.status;
    if !action.applies(&status) {
        if (action == Action::Stop && status == "exited")
            || (action == Action::Start && status == "running")
        {
            return Ok(None);
        }
        return Err(CHANGED);
    }
    check_access()?;
    audit::write(AuditEntry::ContainerControl {
        id: c.id.clone(),
        action,
    });
    let response = request(
        path,
        "POST",
        &format!("/containers/{}/{}", c.id, action.endpoint()),
    )
    .await
    .map_err(|_| "Docker didn't reply. Check the containers before trying again.")?;
    match response.status {
        204 => Ok(Some(c.name)),
        304 if action != Action::Restart => Ok(None),
        _ => Err("Docker couldn't complete the action. Check the containers on the machine."),
    }
}

async fn apply(change: Change, changed: &mut Vec<String>) -> Result<(), &'static str> {
    check_access()?;
    let path = socket().await.map_err(|_| UNAVAILABLE)?;
    let mut targets = select(&change, list(&path).await.map_err(|_| UNAVAILABLE)?)?;
    for c in &mut targets {
        let current = inspect(&path, c).await?;
        if !change.action.applies(&current.state.status) {
            return Err(CHANGED);
        }
        if let Some(id) = current
            .host_config
            .network_mode
            .as_deref()
            .and_then(|mode| mode.strip_prefix("container:"))
        {
            c.dependencies.push(id.to_owned());
        }
    }
    for group in batches(targets, change.action)? {
        let mut results = stream::iter(group)
            .map(|c| change_one(&path, c, change.action))
            .buffer_unordered(6);
        let mut problem = Ok(());
        while let Some(result) = results.next().await {
            match result {
                Ok(Some(name)) => changed.push(name),
                Ok(None) => {}
                Err(error) => problem = Err(error),
            }
        }
        problem?;
    }
    Ok(())
}

pub(super) static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub enum Operation {
    Service(super::service::Request),
    Control(Change),
    Cleanup(Vec<super::cleanup::Item>),
}

impl Operation {
    pub fn preparing(&self) -> bool {
        matches!(
            self,
            Self::Service(
                super::service::Request::Inspect { .. } | super::service::Request::Review { .. }
            )
        )
    }
}

pub async fn run(operation: Operation) -> Outcome {
    static PREPARING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let lock = if operation.preparing() {
        &PREPARING
    } else {
        &BUSY
    };
    let Ok(_guard) = lock.try_lock() else {
        return Outcome {
            problem: Some(
                "Another container action is running. Try again when it finishes.".into(),
            ),
            ..Outcome::default()
        };
    };
    match operation {
        Operation::Service(request) => {
            let mut outcome = Outcome::default();
            outcome.problem = super::service::run(request, &mut outcome)
                .await
                .err()
                .map(str::to_owned);
            outcome
        }
        Operation::Control(change) => {
            timed(async |outcome| apply(change, &mut outcome.changed).await).await
        }
        Operation::Cleanup(items) => {
            timed(async |outcome| super::cleanup::apply(items, outcome).await).await
        }
    }
}

pub(super) async fn timed(
    action: impl AsyncFnOnce(&mut Outcome) -> Result<(), &'static str>,
) -> Outcome {
    let mut outcome = Outcome::default();
    let limit = Duration::from_secs(90);
    outcome.problem = tokio::time::timeout(
        limit,
        crate::http::RESPONSE_TIMEOUT.scope(limit, action(&mut outcome)),
    )
    .await
    .unwrap_or(Err(
        "Docker took too long. Check the containers before trying again.",
    ))
    .err()
    .map(str::to_owned);
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn example(id: char, state: &str) -> Container {
        serde_json::from_value(json!({"id":id.to_string().repeat(64),"name":format!("demo-{id}"),"state":state,"project":"demo","image":"web","imageId":"image","created":1,"networks":[],"volumes":[],"ports":[]})).unwrap()
    }
    fn change(items: &[Container]) -> Change {
        Change {
            action: Action::Restart,
            project: Some("demo".to_string()),
            members: items
                .iter()
                .map(|c| Member {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    state: c.state.clone(),
                })
                .collect(),
        }
    }
    #[test]
    fn identifies_a_retagged_hub_with_a_custom_project_name() {
        let row = serde_json::from_value::<super::super::Summary>(json!({
            "Id":"a".repeat(64),"Names":["/custom-hub-1"],"Image":"sha256:deadbeef",
            "ImageID":"sha256:deadbeef","State":"running","Status":"Up","Created":1,
            "Command":"/usr/local/bin/node dist/main.mjs",
            "Labels":{"com.docker.compose.project":"demo","com.docker.compose.service":"hub"}
        }))
        .unwrap();
        let mut items = vec![Container::from(row), example('b', "running")];
        mark_protected(&mut items);
        assert!(items.iter().all(|c| c.protected));
    }

    #[test]
    fn refuses_auto_removal_and_private_hub_services() {
        let c = example('a', "running");
        let inspect = |auto_remove: bool, env: &str| {
            serde_json::from_value(json!({
                "Id":c.id,"Name":format!("/{}",c.name),"State":{"Status":"running"},
                "Config":{"Env":[env]},"HostConfig":{"AutoRemove":auto_remove}
            }))
            .unwrap()
        };
        assert!(verify(&c, inspect(false, "LANG=C")).is_ok());
        assert!(
            verify(&c, inspect(true, "LANG=C"))
                .err()
                .unwrap()
                .contains("automatically deletes")
        );
        for key in [
            "POSTGRES_USER=fleetfrog",
            "POSTGRES_DB=fleetfrog",
            "FLEETFROG_DATABASE_URL=private",
        ] {
            assert_eq!(verify(&c, inspect(false, key)).err(), Some(PROTECTED));
        }
    }

    #[test]
    fn one_off_commands_do_not_join_a_project_start() {
        let mut items = vec![example('a', "exited"), example('b', "exited")];
        let mut request = change(&items[..1]);
        request.action = Action::Start;
        items[1].one_off = true;
        assert_eq!(select(&request, items).unwrap().len(), 1);
        assert!(!Action::Restart.applies("restarting"));
    }

    #[test]
    fn starts_dependencies_first_and_stops_them_last() {
        let mut app = example('a', "running");
        let mut db = example('b', "running");
        db.service = Some("postgres".into());
        app.dependencies = vec!["postgres".into()];
        let items = vec![app, db];
        assert_eq!(
            batches(items.clone(), Action::Start).unwrap()[0][0].name,
            "demo-b"
        );
        assert_eq!(batches(items, Action::Stop).unwrap()[0][0].name, "demo-a");
    }

    #[test]
    fn restart_leaves_stopped_members_alone() {
        let items = vec![example('a', "running"), example('b', "exited")];
        let selected = select(&change(&items), items).unwrap();
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].name, "demo-a");
    }
    #[test]
    fn checks_the_whole_project_before_acting() {
        let items = vec![example('a', "running"), example('b', "exited")];
        let request = change(&items);
        for changed in [
            vec![items[0].clone()],
            vec![items[0].clone(), example('b', "running")],
            vec![items[0].clone(), example('c', "exited")],
            vec![items[0].clone(), items[1].clone(), example('c', "running")],
        ] {
            assert_eq!(select(&request, changed).err(), Some(CHANGED));
        }
    }
    #[test]
    fn protects_the_hub_and_its_database_even_when_selected_individually() {
        let mut items = vec![example('a', "running"), example('b', "running")];
        items[0].image = "ghcr.io/jameswyse/fleetfrog-hub:1".into();
        items[1].image = "postgres:18".into();
        mark_protected(&mut items);
        assert_eq!(
            select(&change(&items), items.clone()).err(),
            Some(PROTECTED)
        );
        let mut request = change(&items[1..]);
        request.project = None;
        assert_eq!(select(&request, items).err(), Some(PROTECTED));
    }
}
