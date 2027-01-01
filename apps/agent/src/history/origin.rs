use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::Arc;

use serde_json::Value;

use super::antigravity::Workspace;
use super::content::clean;
use super::sources::SessionFile;
use super::transcript::{open, read_line};
use crate::config::is_uuid;
use crate::git::{self, remote::remote_identity};
use crate::paths;
use crate::protocol::{HistoryOrigin, HistoryTool, RepositoryIdentity, Worktree};
use crate::scanner::Scanner;
use crate::silent_drives::{ask, ask_in_steps};

const FOLDER_BYTES: usize = 4096;

fn session_id(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|id| is_uuid(id))
        .map(str::to_ascii_lowercase)
}

pub(super) fn folder(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|path| path.starts_with('/') && path.len() <= FOLDER_BYTES && !path.contains('\0'))
        .filter(|path| clean(path) == *path)
        .map(String::from)
}

fn codex(meta: &Value) -> HistoryOrigin {
    let spawned = &meta["source"]["subagent"]["thread_spawn"];

    HistoryOrigin {
        folder: folder(&meta["cwd"]),
        repository: meta["git"]["repository_url"]
            .as_str()
            .and_then(remote_identity),
        parent: session_id(&meta["parent_thread_id"])
            .or_else(|| session_id(&spawned["parent_thread_id"])),
        forked_from: session_id(&meta["forked_from_id"]),
    }
}

fn claude(message: &Value, file: &SessionFile) -> HistoryOrigin {
    let recording = &file.key.recording;

    HistoryOrigin {
        folder: folder(&message["cwd"]),
        repository: None,
        parent: recording
            .subagent
            .is_some()
            .then(|| recording.session.clone()),
        forked_from: session_id(&message["forkedFrom"]["sessionId"])
            .filter(|session| *session != recording.session),
    }
}

pub fn read_origin(file: &SessionFile) -> io::Result<HistoryOrigin> {
    if let Some(session) = file.zcode() {
        return Ok(session.origin.clone());
    }
    if let Some(session) = file.opencode() {
        return Ok(super::opencode::origin(session));
    }
    if let Some(session) = file.grok() {
        let recording = &file.key.recording;
        return Ok(HistoryOrigin {
            folder: session.folder.clone(),
            repository: None,
            parent: recording
                .subagent
                .as_ref()
                .map(|_| recording.session.clone()),
            forked_from: None,
        });
    }
    if file.key.tool == HistoryTool::Antigravity {
        return super::antigravity::origin(file);
    }
    if file.key.tool == HistoryTool::KimiCode {
        return Ok(super::kimi::origin(file));
    }
    let mut input = open(&file.path, 0)?;
    let mut buffer = Vec::new();

    while let Some(line) = read_line(&mut input, &mut buffer)? {
        let row = line.row.unwrap_or_default();

        match (file.key.tool, row["type"].as_str()) {
            (HistoryTool::Deepseek, Some("session")) => {
                let parent = super::deepseek::session_key(&row["parentSession"])
                    .filter(|id| *id != file.key.recording.session);
                let child = row["origin"] == "subagent";
                return Ok(HistoryOrigin {
                    folder: folder(&row["cwd"]),
                    repository: None,
                    parent: parent.clone().filter(|_| child),
                    forked_from: parent.filter(|_| !child),
                });
            }
            (HistoryTool::Pi, Some("session")) => {
                let first_entry = read_line(&mut input, &mut buffer)?.and_then(|line| line.row);

                return Ok(super::pi::origin(&row, &first_entry.unwrap_or_default()));
            }
            (HistoryTool::Codex, Some("session_meta")) => return Ok(codex(&row["payload"])),
            (HistoryTool::ClaudeCode, Some("user" | "assistant")) => return Ok(claude(&row, file)),
            _ => (),
        }
    }

    Ok(claude(&Value::Null, file))
}

pub(super) fn recorded_workspace(file: &SessionFile) -> io::Result<Workspace> {
    match file.key.tool {
        HistoryTool::Antigravity => {
            let workspace = super::antigravity::workspace(file)?;

            workspace
                .is_placed()
                .then_some(workspace)
                .ok_or_else(|| io::ErrorKind::InvalidData.into())
        }
        HistoryTool::KimiCode => Ok(Workspace {
            origin: super::kimi::readable_origin(file)?,
            folders: Vec::new(),
        }),
        HistoryTool::GrokBuild if file.grok().is_some_and(|session| session.incomplete) => {
            Err(io::ErrorKind::ResourceBusy.into())
        }
        _ => Ok(Workspace {
            origin: read_origin(file)?,
            folders: file
                .grok()
                .map(|session| session.folders.iter().cloned().collect())
                .unwrap_or_default(),
        }),
    }
}

pub(super) struct ManagedWorktree {
    pub path: String,
    repository_name: String,
}

pub(super) fn managed_worktree(folder: &str) -> Option<ManagedWorktree> {
    for (container, name_index) in [(".t3/worktrees", 0), (".codex/worktrees", 1)] {
        let container = paths::join(&paths::home(), container);
        let Some(rest) = folder
            .strip_prefix(&container)
            .and_then(|rest| rest.strip_prefix('/'))
        else {
            continue;
        };
        let parts: Vec<&str> = rest.split('/').take(2).collect();

        if parts.len() == 2 {
            return Some(ManagedWorktree {
                path: format!("{container}/{}", parts.join("/")),
                repository_name: parts[name_index].to_string(),
            });
        }
    }

    None
}

fn repository_around(folder: &Path) -> Option<String> {
    let folder = folder.canonicalize().ok()?;
    let checkout = folder
        .ancestors()
        .find(|parent| parent.join(".git").exists())?;

    Some(checkout.to_str()?.to_string())
}

#[derive(Clone)]
enum Siblings {
    None,
    Worktrees(RepositoryIdentity),
    Mixed,
}

async fn identify_siblings(parent: &str) -> Siblings {
    let folder = parent.to_string();
    let checkouts: Vec<String> = ask_in_steps(parent, move |steps| {
        let entries = Path::new(&folder).read_dir().into_iter().flatten();

        entries
            .flatten()
            .inspect(|_| steps.advance())
            .filter(|entry| entry.path().join(".git").exists())
            .filter_map(|entry| entry.path().into_os_string().into_string().ok())
            .collect()
    })
    .await
    .unwrap_or_default();
    let mut found = Siblings::None;

    for path in checkouts {
        let Some(checkout) = git::locate_checkout(&path).await else {
            continue;
        };
        let agrees = match &found {
            Siblings::Worktrees(identity) => *identity == checkout.identity,
            _ => true,
        };

        if !agrees || checkout.worktree == Worktree::Main {
            return Siblings::Mixed;
        }

        found = Siblings::Worktrees(checkout.identity);
    }

    found
}

pub struct Repositories {
    scanner: Arc<Scanner>,
    folders: HashMap<String, Option<RepositoryIdentity>>,
    siblings: HashMap<String, Siblings>,
}

impl Repositories {
    pub fn new(scanner: Arc<Scanner>) -> Self {
        Self {
            scanner,
            folders: HashMap::new(),
            siblings: HashMap::new(),
        }
    }

    pub fn forget(&mut self) {
        self.folders.clear();
        self.siblings.clear();
    }

    pub async fn identify(&mut self, folder: &str) -> Option<RepositoryIdentity> {
        let folder = paths::resolve("/", folder);

        if let Some(known) = self.folders.get(&folder) {
            return known.clone();
        }

        let identity = self.find(&folder).await;

        self.folders.insert(folder, identity.clone());
        identity
    }

    async fn find(&mut self, folder: &str) -> Option<RepositoryIdentity> {
        let wanted = folder.to_string();
        let (existing, checkout) = ask(folder, move || {
            let existing = Path::new(&wanted).ancestors().find(|path| path.is_dir())?;

            Some((existing.to_str()?.to_string(), repository_around(existing)))
        })
        .await
        .ok()??;
        let inside = match checkout {
            Some(checkout) => git::locate_checkout(&checkout)
                .await
                .map(|checkout| checkout.identity),
            None => None,
        };

        if inside.is_some() || existing == folder {
            return inside;
        }

        let managed = managed_worktree(folder)?;
        let parent = paths::dirname(&managed.path);
        let siblings = match self.siblings.get(&parent) {
            Some(known) => known.clone(),
            None => {
                let found = identify_siblings(&parent).await;

                self.siblings.insert(parent, found.clone());
                found
            }
        };

        match siblings {
            Siblings::Worktrees(identity) => Some(identity),
            Siblings::Mixed => None,
            Siblings::None => {
                self.scanner.discovered().await;
                self.scanner.repository_named(&managed.repository_name)
            }
        }
    }
}
