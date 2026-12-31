use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use futures_util::StreamExt;
use futures_util::stream;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::Mutex;

use super::pictures;
pub use super::server::Unavailable;
use super::server::{OPERATE, ProjectSettings, READ, T3Server};
use crate::audit::{self, AuditEntry};
use crate::cancel::Cancel;
use crate::policy::load_policy;
use crate::protocol::{Count, Tier};
use crate::silent_drives::{PLACES_ASKED_AT_ONCE, ask};
use crate::{log, paths};

const FINISHED: [&str; 6] = [
    "idle",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "rolled_back",
];
const PLAN_MODE: &str = "plan";
const LONGEST_NAME: usize = 128;
const SCRIPTS: &str = "defaultProjectScripts";
const DEFAULT_MODEL: &str = "defaultModelSelection";
const NEW_THREADS: &str = "defaultThreadEnvMode";

static CHANGING: LazyLock<Mutex<()>> = LazyLock::new(Mutex::default);

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum Request {
    Read { folders: Vec<String> },
    Change { changes: Vec<Change> },
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
pub struct Change {
    id: String,
    project: Target,
    #[serde(deserialize_with = "Option::deserialize")]
    title: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    icon: Option<NewIcon>,
    folders: Vec<AddedFolder>,
    restore: bool,
    archive: Vec<String>,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum Target {
    New {
        id: String,
        title: String,
        folder: AddedFolder,
    },
    Existing {
        id: String,
        folder: String,
    },
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
pub struct AddedFolder {
    path: String,
    repository: bool,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum NewIcon {
    Lucide { name: String, color: String },
    Picture { png: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum Reply {
    Projects {
        projects: Vec<Project>,
    },
    Changed {
        results: Vec<ChangeResult>,
        stopped: Option<Unavailable>,
    },
    Unavailable {
        reason: Unavailable,
    },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    id: String,
    title: String,
    folder: Folder,
    added_folders: Vec<Folder>,
    icon: Option<Icon>,
    archived: bool,
    unfinished: bool,
    own_settings: Option<OwnSettings>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    path: String,
    requested_path: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum Icon {
    Lucide { name: String, color: String },
    Picture { hash: String },
    Other { description: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OwnSettings {
    scripts: Vec<String>,
    default_model: bool,
    new_threads: bool,
    others: Count,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ChangeResult {
    id: String,
    problem: Option<Problem>,
    leftovers: Vec<Leftover>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum Problem {
    ProjectChanged {},
    FolderUnavailable { path: String },
    InvalidPicture {},
    PictureNotSaved {},
    Refused { detail: Option<String> },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Leftover {
    id: String,
    outcome: LeftoverOutcome,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftoverOutcome {
    Archived,
    Unfinished,
    ProjectChanged,
    Refused,
}

#[derive(Deserialize)]
struct SavedProjects {
    projects: Vec<SavedProject>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct SavedProject {
    id: String,
    title: String,
    workspace_root: String,
    tracked_folders: Vec<TrackedFolder>,
    project_icon: Value,
    #[serde(deserialize_with = "Option::deserialize")]
    favicon_path: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    archived_at: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    deleted_at: Option<String>,
    scripts: Vec<Script>,
    default_model_selection: Value,
    default_thread_env_mode: Value,
    auto_pull: bool,
}

#[derive(Deserialize, Clone, Debug)]
struct TrackedFolder {
    path: String,
}

#[derive(Deserialize, Clone, Debug)]
struct Script {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadSnapshot {
    threads: Vec<Thread>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    project_id: String,
    status: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pending_runtime_request: Option<IgnoredAny>,
    #[serde(default)]
    activity_run_status: Option<IgnoredAny>,
    #[serde(default)]
    pending_background_tasks: Vec<IgnoredAny>,
    #[serde(default)]
    blocked_on_thread_wait: bool,
    #[serde(default)]
    handoff_blocked: bool,
    #[serde(default)]
    pending_guest_message_count: u64,
    #[serde(default)]
    limit_recovery: Option<LimitRecovery>,
    interaction_mode: String,
    has_actionable_proposed_plan: bool,
    #[serde(default)]
    deleted_at: Option<IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LimitRecovery {
    auto_resume: bool,
}

impl Thread {
    fn is_unfinished(&self) -> bool {
        self.deleted_at.is_none()
            && (!FINISHED.contains(&self.status.as_str())
                || self.pending_runtime_request.is_some()
                || self.activity_run_status.is_some()
                || !self.pending_background_tasks.is_empty()
                || self.blocked_on_thread_wait
                || self.handoff_blocked
                || self.pending_guest_message_count > 0
                || (self.interaction_mode == PLAN_MODE && self.has_actionable_proposed_plan)
                || self
                    .limit_recovery
                    .as_ref()
                    .is_some_and(|recovery| recovery.auto_resume))
    }
}

impl SavedProject {
    fn folders(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.workspace_root.as_str())
            .chain(self.tracked_folders.iter().map(|folder| &*folder.path))
    }

    fn icon(&self, pictures: &str) -> Option<Icon> {
        let field = |name: &str| self.project_icon[name].as_str().map(String::from);

        if !self.project_icon.is_null() {
            return Some(
                match (field("kind").as_deref(), field("name"), field("color")) {
                    (Some("lucide"), Some(name), Some(color))
                        if self.project_icon.get("monogram").is_none()
                            && self.project_icon.get("monogramText").is_none() =>
                    {
                        Icon::Lucide { name, color }
                    }
                    _ => Icon::Other {
                        description: field("emoji").or_else(|| field("text")).unwrap_or_default(),
                    },
                },
            );
        }

        self.favicon_path
            .as_ref()
            .map(|path| match pictures::saved_hash(pictures, path) {
                Some(hash) => Icon::Picture { hash: hash.into() },
                None => Icon::Other {
                    description: path.clone(),
                },
            })
    }

    fn own_settings(&self, settings: &ProjectSettings) -> Option<OwnSettings> {
        let none = Map::new();
        let overrides = settings
            .project_settings_overrides
            .get(&self.id)
            .unwrap_or(&none);
        let own_scripts = match overrides.get(SCRIPTS) {
            None => None,
            Some(scripts) => Some(Vec::<Script>::deserialize(scripts).ok()?),
        };
        let removes_every_script = own_scripts.as_ref().is_some_and(Vec::is_empty);
        let mut scripts = own_scripts.unwrap_or_default();
        let mut own = OwnSettings {
            scripts: Vec::new(),
            default_model: overrides.contains_key(DEFAULT_MODEL),
            new_threads: overrides.contains_key(NEW_THREADS),
            others: overrides
                .keys()
                .filter(|name| ![SCRIPTS, DEFAULT_MODEL, NEW_THREADS].contains(&name.as_str()))
                .count() as Count
                + Count::from(removes_every_script),
        };

        if !settings.project_settings_folded {
            scripts.extend(self.scripts.iter().cloned());
            own.default_model |= !self.default_model_selection.is_null();
            own.new_threads |= !self.default_thread_env_mode.is_null();
            own.others += Count::from(self.auto_pull);
        }

        own.scripts = scripts.into_iter().map(|script| script.name).collect();
        Some(own)
    }
}

struct ResolvedFolders(HashMap<String, String>);

impl ResolvedFolders {
    async fn read<'a>(folders: impl Iterator<Item = &'a str>) -> Self {
        let folders: HashSet<String> = folders.map(String::from).collect();

        Self(
            stream::iter(folders)
                .map(|folder| async move {
                    let target = folder.clone();
                    let resolved = ask(&folder, move || paths::resolve_existing(&target)).await;
                    let resolved = match resolved {
                        Ok(Ok(resolved)) => resolved,
                        _ => paths::normalize(&folder),
                    };

                    (folder, resolved)
                })
                .buffer_unordered(PLACES_ASKED_AT_ONCE)
                .collect()
                .await,
        )
    }

    fn target<'a>(&'a self, folder: &'a str) -> &'a str {
        self.0.get(folder).map_or(folder, String::as_str)
    }

    fn cover<'a>(
        &self,
        mut inner: impl Iterator<Item = &'a str>,
        outer: impl Iterator<Item = &'a str>,
    ) -> bool {
        let outer: HashSet<&str> = outer.map(|folder| self.target(folder)).collect();

        inner.all(|folder| outer.contains(self.target(folder)))
    }
}

async fn saved_projects(server: &T3Server) -> Result<Vec<SavedProject>, Unavailable> {
    let SavedProjects { mut projects } = server.get("/api/projects").await?;

    projects.retain(|project| project.deleted_at.is_none());
    Ok(projects)
}

async fn unfinished_projects(server: &T3Server) -> Result<HashSet<String>, Unavailable> {
    let snapshot: ThreadSnapshot = server
        .get("/api/orchestration/shell?omitIdleSubagents=1")
        .await?;

    Ok(snapshot
        .threads
        .into_iter()
        .filter(Thread::is_unfinished)
        .map(|thread| thread.project_id)
        .collect())
}

async fn read(server: &T3Server, requested: &[String]) -> Result<Vec<Project>, Unavailable> {
    let (projects, unfinished, settings) = tokio::join!(
        saved_projects(server),
        unfinished_projects(server),
        server.project_settings(),
    );
    let (projects, unfinished) = (projects?, unfinished?);
    let resolved = ResolvedFolders::read(
        projects
            .iter()
            .flat_map(SavedProject::folders)
            .chain(requested.iter().map(String::as_str)),
    )
    .await;
    let mut asked_for: HashMap<&str, &str> = HashMap::new();

    for folder in requested {
        asked_for.entry(resolved.target(folder)).or_insert(folder);
    }

    let pictures = pictures::folder();
    let folder = |path: &str| Folder {
        path: path.into(),
        requested_path: asked_for
            .get(resolved.target(path))
            .map(|&path| path.into()),
    };

    Ok(projects
        .into_iter()
        .map(|project| Project {
            folder: folder(&project.workspace_root),
            added_folders: project
                .tracked_folders
                .iter()
                .map(|added| folder(&added.path))
                .collect(),
            icon: project.icon(&pictures),
            archived: project.archived_at.is_some(),
            unfinished: unfinished.contains(&project.id),
            own_settings: settings
                .as_ref()
                .ok()
                .and_then(|settings| project.own_settings(settings)),
            id: project.id,
            title: project.title,
        })
        .filter(|project| {
            std::iter::once(&project.folder)
                .chain(&project.added_folders)
                .any(|folder| folder.requested_path.is_some())
        })
        .collect())
}

enum Stop {
    Problem(Problem),
    Everything(Unavailable),
}

impl From<Unavailable> for Stop {
    fn from(reason: Unavailable) -> Self {
        Stop::Everything(reason)
    }
}

impl From<Problem> for Stop {
    fn from(problem: Problem) -> Self {
        Stop::Problem(problem)
    }
}

struct Expected<'a> {
    id: &'a str,
    title: &'a str,
    folder: &'a str,
    folders: &'a [&'a str],
    archived: bool,
    icon: Option<&'a Value>,
    picture: Option<&'a str>,
}

impl Expected<'_> {
    async fn describes(&self, saved: &SavedProject) -> bool {
        let resolved = ResolvedFolders::read(
            saved
                .folders()
                .chain([self.folder])
                .chain(self.folders.iter().copied()),
        )
        .await;

        saved.id == self.id
            && saved.title == self.title
            && saved.archived_at.is_some() == self.archived
            && resolved.target(&saved.workspace_root) == resolved.target(self.folder)
            && resolved.cover(self.folders.iter().copied(), saved.folders())
            && self.icon.is_none_or(|icon| saved.project_icon == *icon)
            && self
                .picture
                .is_none_or(|picture| saved.favicon_path.as_deref() == Some(picture))
    }
}

async fn send(
    server: &T3Server,
    command: Value,
    expected: Expected<'_>,
) -> Result<SavedProject, Stop> {
    audit::write(AuditEntry::T3ProjectChange {
        command: command.clone(),
    });

    let saved: SavedProject =
        server
            .mutate_project(&command)
            .await?
            .map_err(|refused| Problem::Refused {
                detail: refused.detail,
            })?;

    if !expected.describes(&saved).await {
        return Err(Unavailable::Unrecognised.into());
    }

    Ok(saved)
}

async fn check_folder(folder: &AddedFolder, repositories: &HashSet<String>) -> Result<(), Problem> {
    let path = folder.path.clone();
    let found = path.starts_with('/')
        && (!folder.repository || repositories.contains(&path))
        && ask(&folder.path, move || std::path::Path::new(&path).is_dir())
            .await
            .unwrap_or(false);

    if found {
        Ok(())
    } else {
        Err(Problem::FolderUnavailable {
            path: folder.path.clone(),
        })
    }
}

fn named(folders: &[&str]) -> Value {
    folders
        .iter()
        .map(|path| {
            let name = path.rsplit('/').find(|part| !part.is_empty());
            let name: String = name.unwrap_or(path).chars().take(LONGEST_NAME).collect();

            json!({"path": path, "name": name.trim()})
        })
        .collect()
}

async fn create(
    server: &T3Server,
    change: &Change,
    id: &str,
    title: &str,
    folder: &str,
) -> Result<SavedProject, Stop> {
    let folders: Vec<&str> = change
        .folders
        .iter()
        .map(|folder| &*folder.path)
        .filter(|added| *added != folder)
        .collect();

    send(
        server,
        json!({
            "type": "project.create",
            "commandId": format!("{}:create", change.id),
            "projectId": id,
            "title": title,
            "workspaceRoot": folder,
            "trackedFolders": named(&folders),
        }),
        Expected {
            id,
            title,
            folder,
            folders: &folders,
            archived: false,
            icon: None,
            picture: None,
        },
    )
    .await
}

fn choose_icon(icon: &NewIcon, pictures: &str) -> Result<(Value, Option<String>), Problem> {
    match icon {
        NewIcon::Lucide { name, color } => Ok((
            json!({"kind": "lucide", "name": name, "color": color}),
            None,
        )),
        NewIcon::Picture { png } => {
            let picture = pictures::decode(png).ok_or(Problem::InvalidPicture {})?;
            let path = pictures::save(pictures, &picture).map_err(|error| {
                log::warning("Could not save a project picture for T3 Code", error);
                Problem::PictureNotSaved {}
            })?;

            Ok((Value::Null, Some(path)))
        }
    }
}

async fn update(
    server: &T3Server,
    change: &Change,
    project: &SavedProject,
    pictures: &str,
) -> Result<(), Stop> {
    let resolved = ResolvedFolders::read(
        project
            .folders()
            .chain(change.folders.iter().map(|folder| &*folder.path)),
    )
    .await;
    let folders: Vec<&str> = change
        .folders
        .iter()
        .map(|folder| &*folder.path)
        .filter(|folder| !resolved.cover(std::iter::once(*folder), project.folders()))
        .collect();
    let restores = change.restore && project.archived_at.is_some();
    let title = change
        .title
        .as_deref()
        .filter(|title| *title != project.title);
    let (icon, picture) = match &change.icon {
        None => (None, None),
        Some(icon) => {
            let (icon, picture) = choose_icon(icon, pictures)?;
            let is_set = project.project_icon == icon
                && (picture.is_none() || project.favicon_path == picture);

            if is_set {
                (None, None)
            } else {
                (Some(icon), picture)
            }
        }
    };
    let mut fields = Map::new();

    if let Some(title) = title {
        fields.insert("title".into(), title.into());
    }

    if let Some(icon) = &icon {
        fields.insert("projectIcon".into(), icon.clone());
    }

    if let Some(picture) = &picture {
        fields.insert("faviconPath".into(), picture.as_str().into());
    }

    if !folders.is_empty() {
        fields.insert("trackFolders".into(), named(&folders));
    }

    if restores {
        fields.insert("archived".into(), false.into());
    }

    if fields.is_empty() {
        return Ok(());
    }

    fields.insert("type".into(), "project.update".into());
    fields.insert("commandId".into(), format!("{}:update", change.id).into());
    fields.insert("projectId".into(), project.id.as_str().into());

    send(
        server,
        Value::Object(fields),
        Expected {
            id: &project.id,
            title: title.unwrap_or(&project.title),
            folder: &project.workspace_root,
            folders: &folders,
            archived: false,
            icon: Some(icon.as_ref().unwrap_or(&project.project_icon)),
            picture: picture.as_deref(),
        },
    )
    .await
    .map(|_| ())
}

async fn combine(
    server: &T3Server,
    change: &Change,
    repositories: &HashSet<String>,
    pictures: &str,
) -> Result<String, Stop> {
    let new_folder = match &change.project {
        Target::New { folder, .. } => Some(folder),
        Target::Existing { .. } => None,
    };

    for folder in change.folders.iter().chain(new_folder) {
        check_folder(folder, repositories).await?;
    }

    let projects = saved_projects(server).await?;
    let saved = |id: &str| projects.iter().find(|project| project.id == id).cloned();
    let (project, folder) = match &change.project {
        Target::New { id, title, folder } => {
            let project = match saved(id) {
                Some(project) => project,
                None => create(server, change, id, title, &folder.path).await?,
            };

            (project, &folder.path)
        }
        Target::Existing { id, folder } => (saved(id).ok_or(Problem::ProjectChanged {})?, folder),
    };
    let main_folders = [folder.as_str(), &project.workspace_root];
    let resolved = ResolvedFolders::read(main_folders.into_iter()).await;
    let moved = resolved.target(folder) != resolved.target(&project.workspace_root);

    if moved || (project.archived_at.is_some() && !change.restore) {
        return Err(Problem::ProjectChanged {}.into());
    }

    update(server, change, &project, pictures).await?;
    Ok(project.id)
}

async fn archive(
    server: &T3Server,
    change: &Change,
    combined: &str,
    leftover: &str,
) -> Result<LeftoverOutcome, Unavailable> {
    let (projects, unfinished) =
        tokio::try_join!(saved_projects(server), unfinished_projects(server))?;
    let saved = |id: &str| projects.iter().find(|project| project.id == id);
    let (Some(combined), Some(leftover)) = (saved(combined), saved(leftover)) else {
        return Ok(LeftoverOutcome::ProjectChanged);
    };

    if leftover.archived_at.is_some() {
        return Ok(LeftoverOutcome::Archived);
    }

    let resolved = ResolvedFolders::read(combined.folders().chain(leftover.folders())).await;

    if combined.id == leftover.id
        || combined.archived_at.is_some()
        || !resolved.cover(leftover.folders(), combined.folders())
    {
        return Ok(LeftoverOutcome::ProjectChanged);
    }

    if unfinished.contains(&leftover.id) {
        return Ok(LeftoverOutcome::Unfinished);
    }

    let archived = send(
        server,
        json!({
            "type": "project.update",
            "commandId": format!("{}:archive:{}", change.id, leftover.id),
            "projectId": leftover.id,
            "archived": true,
        }),
        Expected {
            id: &leftover.id,
            title: &leftover.title,
            folder: &leftover.workspace_root,
            folders: &[],
            archived: true,
            icon: Some(&leftover.project_icon),
            picture: None,
        },
    )
    .await;

    match archived {
        Ok(_) => Ok(LeftoverOutcome::Archived),
        Err(Stop::Problem(_)) => Ok(LeftoverOutcome::Refused),
        Err(Stop::Everything(reason)) => Err(reason),
    }
}

async fn change(
    server: &T3Server,
    changes: &[Change],
    repositories: &HashSet<String>,
    pictures: &str,
    may_continue: impl Fn() -> Result<(), Unavailable>,
) -> (Vec<ChangeResult>, Option<Unavailable>) {
    let mut results = Vec::new();

    for change in changes {
        if let Err(reason) = may_continue() {
            return (results, Some(reason));
        }

        let mut result = ChangeResult {
            id: change.id.clone(),
            problem: None,
            leftovers: Vec::new(),
        };
        let combined = match combine(server, change, repositories, pictures).await {
            Ok(combined) => combined,
            Err(Stop::Everything(reason)) => return (results, Some(reason)),
            Err(Stop::Problem(problem)) => {
                result.problem = Some(problem);
                results.push(result);
                continue;
            }
        };

        for leftover in &change.archive {
            let outcome = match may_continue() {
                Ok(()) => archive(server, change, &combined, leftover).await,
                Err(reason) => Err(reason),
            };

            match outcome {
                Ok(outcome) => result.leftovers.push(Leftover {
                    id: leftover.clone(),
                    outcome,
                }),
                Err(reason) => {
                    results.push(result);
                    return (results, Some(reason));
                }
            }
        }

        results.push(result);
    }

    (results, None)
}

async fn delete_unused_pictures(server: &T3Server, pictures: &str) {
    let Ok(projects) = saved_projects(server).await else {
        return;
    };
    let used = projects
        .iter()
        .filter_map(|project| project.favicon_path.as_deref())
        .collect();

    if let Err(error) = pictures::delete_unused(pictures, &used) {
        log::warning("Could not delete unused project pictures", error);
    }
}

fn may_continue(stopping: &Cancel) -> Result<(), Unavailable> {
    if !load_policy().is_ok_and(|policy| policy.allows(Tier::T3Projects)) {
        Err(Unavailable::NotAllowed)
    } else if stopping.is_cancelled() {
        Err(Unavailable::Failed)
    } else {
        Ok(())
    }
}

async fn answer_read(folders: &[String], stopping: &Cancel) -> Result<Reply, Unavailable> {
    may_continue(stopping)?;

    let server = T3Server::open(&[READ], stopping).await?;
    let projects = stopping.unless_cancelled(read(&server, folders)).await;

    server.close().await;
    may_continue(stopping)?;
    Ok(Reply::Projects {
        projects: projects.unwrap_or(Err(Unavailable::Failed))?,
    })
}

async fn answer_change(
    changes: &[Change],
    repositories: &HashSet<String>,
    stopping: &Cancel,
) -> Result<Reply, Unavailable> {
    let _changing = CHANGING.lock().await;

    may_continue(stopping)?;

    let server = T3Server::open(&[READ, OPERATE], stopping).await?;
    let pictures = pictures::folder();
    let (results, stopped) = change(&server, changes, repositories, &pictures, || {
        may_continue(stopping)
    })
    .await;

    if stopped.is_none() {
        delete_unused_pictures(&server, &pictures).await;
    }

    server.close().await;
    Ok(Reply::Changed { results, stopped })
}

pub async fn answer(
    request: Request,
    repositories: impl Future<Output = HashSet<String>>,
    stopping: &Cancel,
) -> Reply {
    let answered = match request {
        Request::Read { folders } => answer_read(&folders, stopping).await,
        Request::Change { changes } => answer_change(&changes, &repositories.await, stopping).await,
    };

    answered.unwrap_or_else(|reason| Reply::Unavailable { reason })
}

#[cfg(test)]
mod tests;
