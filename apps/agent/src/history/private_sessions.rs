use std::collections::{BTreeSet, HashMap, HashSet};
use std::io;
use std::os::unix::fs::DirBuilderExt;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};

use super::antigravity;
use super::folder_places::places_of;
use super::in_background;
use super::origin::read_origin;
use super::record::state_folder;
use super::sources::SessionFile;
use super::transcript::{open, read_line};
use crate::files::replace_private;
use crate::paths;
use crate::private_folders::{self, Boundaries, PrivateFolders};
use crate::process::Cancel;
use crate::protocol::{HistoryTool, ThreadSession};
use crate::silent_drives::{PLACES_ASKED_AT_ONCE, ask};

type SessionId = (HistoryTool, String);

#[derive(Clone, Serialize, Deserialize)]
pub struct Visited {
    tool: HistoryTool,
    session: String,
    size: u64,
    modified: i64,
    inode: u64,
    offset: u64,
    folders: BTreeSet<String>,
    parent: Option<String>,
    forked_from: Option<String>,
}

impl Visited {
    fn session(&self) -> SessionId {
        (self.tool, self.session.clone())
    }

    fn parent(&self) -> Option<SessionId> {
        let parent = self.parent.clone().filter(|id| *id != self.session)?;

        Some((self.tool, parent))
    }

    fn original(&self) -> Option<SessionId> {
        Some((self.tool, self.forked_from.clone()?))
    }

    fn is_settled(&self, file: &SessionFile) -> bool {
        let is_unchanged =
            (self.size, self.modified, self.inode) == (file.size, file.modified, file.inode);

        is_unchanged
            && match self.tool {
                HistoryTool::Codex
                | HistoryTool::ClaudeCode
                | HistoryTool::Deepseek
                | HistoryTool::Pi => true,
                HistoryTool::KimiCode | HistoryTool::Antigravity => !self.folders.is_empty(),
                HistoryTool::Opencode | HistoryTool::Zcode | HistoryTool::GrokBuild => false,
            }
    }

    pub fn rewound(self) -> Self {
        Self {
            size: 0,
            offset: 0,
            ..self
        }
    }

    pub fn has_moved_since(&self, file: &SessionFile) -> io::Result<bool> {
        if !records_each_folder(file) || file.is_compressed() {
            return Ok(false);
        }

        Ok(!folders_from(file, &mut { self.offset })?.is_subset(&self.folders))
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Facts {
    files: HashMap<String, Visited>,
    places: HashMap<String, BTreeSet<String>>,
    unplaced: BTreeSet<String>,
}

#[derive(Default)]
pub struct PrivateSessions {
    facts: Facts,
    unsaved: bool,
    saved_unplaced: BTreeSet<String>,
    unread: HashSet<SessionId>,
}

pub struct Screened {
    pub shared: Vec<SessionFile>,
    pub kept: usize,
}

fn facts_path() -> String {
    paths::join(&state_folder(), "session-folders.json")
}

fn session_of(file: &SessionFile) -> SessionId {
    (file.key.tool, file.key.recording.session.clone())
}

fn records_each_folder(file: &SessionFile) -> bool {
    matches!(
        file.key.tool,
        HistoryTool::Codex | HistoryTool::ClaudeCode | HistoryTool::KimiCode
    )
}

fn folders_from(file: &SessionFile, offset: &mut u64) -> io::Result<BTreeSet<String>> {
    let mut input = open(&file.path, *offset)?;
    let mut buffer = Vec::new();
    let mut folders = BTreeSet::new();

    while let Some(line) = read_line(&mut input, &mut buffer)? {
        *offset += line.length;

        let row = line.row.unwrap_or_default();
        let folder = match file.key.tool {
            HistoryTool::Codex => &row["payload"]["cwd"],
            HistoryTool::KimiCode => &row["environmentDisclosure"]["cwd"],
            _ => &row["cwd"],
        };

        if let Some(folder) = folder.as_str().filter(|folder| folder.starts_with('/'))
            && !folders.contains(folder)
        {
            folders.insert(folder.to_owned());
        }
    }

    Ok(folders)
}

fn named(path: &str, error: impl std::fmt::Display) -> io::Error {
    io::Error::other(format!("{path}: {error}"))
}

impl PrivateSessions {
    fn load() -> io::Result<Self> {
        let path = facts_path();
        let mut facts: Facts = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| named(&path, error))?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Facts::default(),
            Err(error) => return Err(named(&path, error)),
        };
        let saved_unplaced = facts.unplaced.clone();
        let unrecognised = facts
            .files
            .values()
            .flat_map(|visited| &visited.folders)
            .filter(|folder| !facts.places.contains_key(*folder));

        facts.unplaced.extend(unrecognised.cloned());

        Ok(Self {
            facts,
            saved_unplaced,
            ..Self::default()
        })
    }

    fn save(&mut self) -> io::Result<()> {
        if self.unsaved {
            let path = facts_path();

            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(state_folder())
                .and_then(|()| replace_private(&path, &serde_json::to_vec(&self.facts)?))
                .map_err(|error| named(&path, error))?;
            self.unsaved = false;
            self.saved_unplaced.clone_from(&self.facts.unplaced);
        }

        Ok(())
    }

    fn visit(&mut self, file: &SessionFile) -> io::Result<()> {
        let known = self.facts.files.get(&file.path);

        if known.is_some_and(|known| known.is_settled(file)) {
            return Ok(());
        }

        let origin = read_origin(file)?;
        let mut offset = known
            .filter(|known| {
                !file.is_compressed() && known.inode == file.inode && known.offset <= file.size
            })
            .map_or(0, |known| known.offset);
        let mut folders = known.map_or_else(BTreeSet::new, |known| known.folders.clone());

        folders.extend(origin.folder);

        if file.key.tool == HistoryTool::Antigravity {
            folders.extend(antigravity::folders(file)?);
        }
        if records_each_folder(file) {
            folders.extend(folders_from(file, &mut offset)?);
        }

        let visited = Visited {
            tool: file.key.tool,
            session: file.key.recording.session.clone(),
            size: file.size,
            modified: file.modified,
            inode: file.inode,
            offset,
            folders,
            parent: origin.parent,
            forked_from: origin.forked_from,
        };

        self.unsaved |= known.is_none_or(|known| {
            (&known.folders, &known.parent, &known.forked_from)
                != (&visited.folders, &visited.parent, &visited.forked_from)
        });

        if known.is_none_or(|known| {
            (known.size, known.modified, known.inode)
                != (visited.size, visited.modified, visited.inode)
        }) {
            self.facts.unplaced.extend(visited.folders.iter().cloned());
        }

        self.facts.files.insert(file.path.clone(), visited);
        Ok(())
    }

    fn visit_all(&mut self, files: &[SessionFile], stopping: &Cancel) -> io::Result<()> {
        self.unread.clear();

        for file in files {
            if stopping.is_cancelled() {
                return Err(io::ErrorKind::Interrupted.into());
            }
            if self.visit(file).is_err() {
                self.unread.insert(session_of(file));
            }
        }

        Ok(())
    }

    async fn find_places(&mut self) {
        let unplaced: Vec<String> = self.facts.unplaced.iter().cloned().collect();
        let mut asked = stream::iter(unplaced)
            .map(|folder| async move {
                let wanted = folder.clone();
                let found = ask(&folder, move || places_of(&wanted)).await.flatten();

                (folder, found)
            })
            .buffer_unordered(PLACES_ASKED_AT_ONCE);

        while let Some((folder, found)) = asked.next().await {
            let Ok(found) = found else {
                continue;
            };

            self.facts.unplaced.remove(&folder);

            if let Some(found) = found {
                let places = self.facts.places.entry(folder).or_default();
                let known = places.len();

                places.extend(found);
                self.unsaved |= places.len() != known;
            }
        }

        self.unsaved |= self.facts.unplaced != self.saved_unplaced;
    }

    fn private(&self, boundaries: &Boundaries) -> HashSet<SessionId> {
        let mut folders: HashMap<SessionId, BTreeSet<&String>> = HashMap::new();
        let mut children: HashMap<SessionId, Vec<SessionId>> = HashMap::new();
        let mut parents: HashMap<SessionId, Vec<SessionId>> = HashMap::new();

        for visited in self.facts.files.values() {
            let session = visited.session();

            folders
                .entry(session.clone())
                .or_default()
                .extend(&visited.folders);

            for original in [visited.parent(), visited.original()].into_iter().flatten() {
                children.entry(original).or_default().push(session.clone());
            }
            if let Some(parent) = visited.parent() {
                parents.entry(session).or_default().push(parent);
            }
        }

        let is_private = |folder: &&String| {
            self.facts.unplaced.contains(*folder)
                || self
                    .facts
                    .places
                    .get(*folder)
                    .is_none_or(|places| boundaries.hold(places))
        };
        let mut spreading: Vec<SessionId> = folders
            .iter()
            .filter(|(session, named)| {
                if named.is_empty() {
                    !parents
                        .get(session)
                        .is_some_and(|parents| parents.iter().any(|id| folders.contains_key(id)))
                } else {
                    named.iter().any(is_private)
                }
            })
            .map(|(session, _)| session.clone())
            .chain(self.unread.iter().cloned())
            .collect();
        let mut private = HashSet::new();

        while let Some(session) = spreading.pop() {
            for related in [&children, &parents] {
                spreading.extend(
                    related
                        .get(&session)
                        .into_iter()
                        .flatten()
                        .filter(|id| !private.contains(*id))
                        .cloned(),
                );
            }
            private.insert(session);
        }

        private
    }

    fn split(&self, files: Vec<SessionFile>, boundaries: &Boundaries) -> Screened {
        let private = self.private(boundaries);
        let (kept, shared): (Vec<_>, Vec<_>) = files
            .into_iter()
            .partition(|file| private.contains(&session_of(file)));
        let kept: HashSet<_> = kept.into_iter().map(|file| file.key).collect();

        Screened {
            shared,
            kept: kept.len(),
        }
    }

    pub fn last_visit(&self, file: &SessionFile) -> Option<Visited> {
        self.facts.files.get(&file.path).cloned()
    }

    pub fn visit_again(&mut self, file: &SessionFile) {
        if let Some(visited) = self.facts.files.remove(&file.path) {
            self.facts
                .files
                .insert(file.path.clone(), visited.rewound());
        }
    }
}

pub async fn screen(
    slot: &mut Option<PrivateSessions>,
    files: Vec<SessionFile>,
    folders: &PrivateFolders,
    stopping: Cancel,
) -> io::Result<Screened> {
    let mut sessions = match slot.take() {
        Some(sessions) => sessions,
        None => in_background(PrivateSessions::load).await?,
    };
    let (mut sessions, files, visited) = in_background(move || {
        let visited = sessions.visit_all(&files, &stopping);

        (sessions, files, visited)
    })
    .await;

    if let Err(stopped) = visited {
        *slot = Some(sessions);
        return Err(stopped);
    }

    sessions.find_places().await;

    let boundaries = folders.boundaries().await;
    let (sessions, screened) = in_background(move || {
        let screened = sessions.save().map(|()| sessions.split(files, &boundaries));

        (sessions, screened)
    })
    .await;

    *slot = Some(sessions);
    screened
}

pub async fn are_shared(sessions: Vec<ThreadSession>) -> bool {
    let Ok(folders) = private_folders::load() else {
        return false;
    };

    if folders.is_empty() {
        return true;
    }

    let boundaries = folders.boundaries().await;

    in_background(move || {
        PrivateSessions::load().is_ok_and(|known| {
            let private = known.private(&boundaries);
            let shared: HashSet<SessionId> = known
                .facts
                .files
                .values()
                .map(Visited::session)
                .filter(|session| !private.contains(session))
                .collect();

            !sessions.is_empty()
                && sessions
                    .into_iter()
                    .all(|named| shared.contains(&(named.tool, named.session)))
        })
    })
    .await
}
