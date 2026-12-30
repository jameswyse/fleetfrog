use std::collections::{BTreeSet, HashMap, HashSet};
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::time::Duration;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::Instant;

use super::antigravity;
use super::folder_places::places_of;
use super::origin::read_origin;
use super::record::state_folder;
use super::sources::{self, Listing, SessionFile};
use super::transcript::{checked_prefix, digest, open, read_hashed_line};
use super::{are_all_in, in_background, permitted_tools};
use crate::files::replace_private;
use crate::paths;
use crate::private_folders::{self, Boundaries, PrivateFolders};
use crate::process::Cancel;
use crate::protocol::{HistoryTool, ThreadSession};
use crate::silent_drives::{PLACES_ASKED_AT_ONCE, ask};
use aws_lc_rs::digest::{Context, SHA256};

const TIME_BETWEEN_CHECKS_PER_CHECK_TIME: u32 = 10;
const LONGEST_TIME_BETWEEN_CHECKS: Duration = Duration::from_secs(1);

type SessionId = (HistoryTool, String);

#[derive(Clone, Serialize, Deserialize)]
pub struct Visited {
    tool: HistoryTool,
    session: String,
    size: u64,
    modified: i64,
    #[serde(default)]
    changed: Option<String>,
    #[serde(default)]
    prefix: Option<String>,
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

    fn matches(&self, file: &SessionFile) -> bool {
        (self.size, self.modified, self.inode) == (file.size, file.modified, file.inode)
            && self.changed == file.changed
            && file.has_stamp()
    }

    fn is_settled(&self, file: &SessionFile) -> bool {
        self.matches(file)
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
        if file.key.tool == HistoryTool::Antigravity {
            return Ok(self.changed != file.changed || !antigravity::still_current(file));
        }
        if !records_each_folder(file) || file.is_compressed() {
            return Ok(false);
        }

        if self.offset > 0
            && checked_prefix(&file.path, self.offset, self.prefix.as_deref()).is_none()
        {
            return Ok(true);
        }

        Ok(!folders_from(file, &mut { self.offset }, None)?.is_subset(&self.folders))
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
    out_of_date: HashSet<HistoryTool>,
    shared: HashSet<SessionId>,
    check_again_at: Option<Instant>,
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

fn folders_from(
    file: &SessionFile,
    offset: &mut u64,
    mut prefix: Option<&mut Context>,
) -> io::Result<BTreeSet<String>> {
    let mut input = open(&file.path, *offset)?;
    let mut buffer = Vec::new();
    let mut folders = BTreeSet::new();

    while let Some(line) = read_hashed_line(&mut input, &mut buffer, prefix.as_deref_mut())? {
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
        let facts: Facts = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| named(&path, error))?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Facts::default(),
            Err(error) => return Err(named(&path, error)),
        };

        Ok(Self {
            saved_unplaced: facts.unplaced.clone(),
            facts,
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

        if !file.has_stamp() || file.grok().is_some_and(|session| session.incomplete) {
            return Err(io::ErrorKind::ResourceBusy.into());
        }

        let origin = read_origin(file)?;
        let mut offset = 0;
        let mut prefix = None;
        let mut folders = known.map_or_else(BTreeSet::new, |known| known.folders.clone());

        folders.extend(origin.folder);

        if file.key.tool == HistoryTool::Antigravity {
            folders.extend(antigravity::folders(file)?);

            if folders.is_empty() && origin.parent.is_none() {
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
        if let Some(session) = file.grok() {
            folders.extend(session.folders.iter().cloned());
        }
        if records_each_folder(file) {
            if !file.is_compressed() {
                let earlier = known.filter(|known| {
                    known.inode == file.inode && known.size < file.size && known.offset <= file.size
                });
                if let Some(earlier) = earlier
                    && let Some(hash) =
                        checked_prefix(&file.path, earlier.offset, earlier.prefix.as_deref())
                {
                    offset = earlier.offset;
                    prefix = Some(hash);
                } else {
                    prefix = Some(Context::new(&SHA256));
                }
            }
            folders.extend(folders_from(file, &mut offset, prefix.as_mut())?);
        }

        let visited = Visited {
            tool: file.key.tool,
            session: file.key.recording.session.clone(),
            size: file.size,
            modified: file.modified,
            changed: file.changed.clone(),
            prefix: prefix.map(digest),
            inode: file.inode,
            offset,
            folders,
            parent: origin.parent,
            forked_from: origin.forked_from,
        };

        self.unsaved |= known.is_none_or(|known| {
            known.changed.is_none() && file.changed.is_some()
                || (&known.folders, &known.parent, &known.forked_from)
                    != (&visited.folders, &visited.parent, &visited.forked_from)
        });

        if known.is_none_or(|known| !known.matches(file)) {
            self.facts.unplaced.extend(visited.folders.iter().cloned());
        }

        self.facts.files.insert(file.path.clone(), visited);
        Ok(())
    }

    fn visit_all(&mut self, listing: Listing, stopping: &Cancel) -> io::Result<Vec<SessionFile>> {
        self.unread.clear();
        self.out_of_date = listing.out_of_date;

        for file in &listing.files {
            if stopping.is_cancelled() {
                return Err(io::ErrorKind::Interrupted.into());
            }
            if self.visit(file).is_err() {
                self.unread.insert(session_of(file));
            }
        }

        Ok(listing.files)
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
                if self.out_of_date.contains(&session.0) {
                    true
                } else if named.is_empty() {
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

    fn share(&mut self, files: Vec<SessionFile>, private: &HashSet<SessionId>) -> Screened {
        let (kept, shared): (Vec<_>, Vec<_>) = files
            .into_iter()
            .partition(|file| private.contains(&session_of(file)));
        let kept: HashSet<_> = kept.into_iter().map(|file| file.key).collect();

        self.shared = shared.iter().map(session_of).collect();
        self.check_again_at = None;

        Screened {
            shared,
            kept: kept.len(),
        }
    }

    fn were_just_checked(&self) -> bool {
        self.check_again_at.is_some_and(|at| Instant::now() < at)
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
        self.check_again_at = None;
    }
}

async fn visit(
    mut sessions: PrivateSessions,
    listing: Listing,
    stopping: Cancel,
) -> (PrivateSessions, io::Result<Vec<SessionFile>>) {
    let (mut sessions, visited) = in_background(move || {
        let visited = sessions.visit_all(listing, &stopping);

        (sessions, visited)
    })
    .await;

    if visited.is_ok() {
        sessions.find_places().await;
    }

    (sessions, visited)
}

async fn find_private(
    sessions: PrivateSessions,
    listing: Listing,
    folders: &PrivateFolders,
    stopping: Cancel,
) -> (
    PrivateSessions,
    io::Result<(Vec<SessionFile>, HashSet<SessionId>)>,
) {
    let (mut sessions, visited) = visit(sessions, listing, stopping).await;
    let files = match visited {
        Ok(files) => files,
        Err(stopped) => return (sessions, Err(stopped)),
    };
    let boundaries = folders.boundaries().await;

    in_background(move || {
        let found = sessions
            .save()
            .map(|()| (files, sessions.private(&boundaries)));

        (sessions, found)
    })
    .await
}

pub async fn screen(
    slot: &mut Option<PrivateSessions>,
    listing: Listing,
    folders: &PrivateFolders,
    stopping: Cancel,
) -> io::Result<Screened> {
    let sessions = match slot.take() {
        Some(sessions) => sessions,
        None => in_background(PrivateSessions::load).await?,
    };
    let (mut sessions, found) = find_private(sessions, listing, folders, stopping).await;
    let screened = found.map(|(files, private)| sessions.share(files, &private));

    *slot = Some(sessions);
    screened
}

pub async fn are_still_shared(
    slot: &mut Option<PrivateSessions>,
    tools: Vec<HistoryTool>,
    folders: &PrivateFolders,
    stopping: Cancel,
) -> bool {
    let Some(sessions) = slot.take_if(|sessions| !sessions.were_just_checked()) else {
        return true;
    };
    let begun = Instant::now();
    let listing = in_background(move || sources::list(&tools)).await;
    let (mut sessions, found) = find_private(sessions, listing, folders, stopping).await;
    let are_shared = found.is_ok_and(|(_, private)| private.is_disjoint(&sessions.shared));
    let pause = begun.elapsed() * TIME_BETWEEN_CHECKS_PER_CHECK_TIME;

    sessions.check_again_at =
        are_shared.then(|| Instant::now() + pause.min(LONGEST_TIME_BETWEEN_CHECKS));
    *slot = Some(sessions);
    are_shared
}

pub async fn are_shared(
    sessions: Vec<ThreadSession>,
    configured: &watch::Receiver<Vec<HistoryTool>>,
    stopping: Cancel,
) -> bool {
    let Ok(folders) = private_folders::load() else {
        return false;
    };

    if folders.is_empty() {
        return true;
    }

    let tools: HashSet<HistoryTool> = sessions.iter().map(|named| named.tool).collect();
    let tools = Vec::from_iter(tools);
    let are_collected = || are_all_in(&tools, &permitted_tools(configured));

    if !are_collected() {
        return false;
    }

    let listed = tools.clone();
    let Ok((known, listing)) =
        in_background(move || PrivateSessions::load().map(|known| (known, sources::list(&listed))))
            .await
    else {
        return false;
    };
    let (known, visited) = visit(known, listing, stopping).await;
    let boundaries = folders.boundaries().await;

    visited.is_ok()
        && in_background(move || {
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
        .await
        && private_folders::load().is_ok_and(|now| now == folders)
        && are_collected()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::sources::{Source, session_file};
    use crate::protocol::Recording;
    use crate::test_support::Sandbox;

    #[test]
    fn the_saved_digest_covers_only_the_rows_checked_for_private_folders() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let first = "{\"cwd\":\"/shared\"}\n";
        std::fs::write(&path, format!("{first}unfinished")).unwrap();
        let file = session_file(
            path.clone().into(),
            HistoryTool::ClaudeCode,
            Recording {
                session: "one".into(),
                subagent: None,
            },
            Source::Log,
        )
        .unwrap();
        let mut hash = Context::new(&SHA256);
        let mut offset = 0;
        let folders = folders_from(&file, &mut offset, Some(&mut hash)).unwrap();
        std::fs::write(&path, first.replace("shared", "hidden")).unwrap();
        assert!(folders.contains("/shared"));
        assert_eq!(offset, first.len() as u64);
        let saved = digest(hash);
        assert_eq!(saved, crate::sha256_hex(first.as_bytes()));
        assert!(checked_prefix(&path, offset, Some(&saved)).is_none());
    }

    #[test]
    fn a_scan_rechecks_bytes_screened_before_an_edit() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let row = |folder: &str| format!("{{\"type\":\"user\",\"cwd\":\"/{folder}\"}}\n");
        let listed = || {
            session_file(
                path.clone().into(),
                HistoryTool::ClaudeCode,
                Recording {
                    session: "one".into(),
                    subagent: None,
                },
                Source::Log,
            )
            .unwrap()
        };
        let mut private = PrivateSessions::default();
        std::fs::write(&path, row("shared")).unwrap();
        private.visit(&listed()).unwrap();
        std::fs::write(&path, row("shared").repeat(2)).unwrap();
        let file = listed();
        private.visit(&file).unwrap();
        let screened = private.share(vec![file], &HashSet::new());
        let shared = &screened.shared[0];
        let visited = private.last_visit(shared).unwrap();
        assert!(!visited.has_moved_since(shared).unwrap());
        std::fs::write(&path, row("hidden") + &row("shared")).unwrap();
        assert!(visited.has_moved_since(shared).unwrap());
    }

    #[test]
    fn a_pending_antigravity_upload_notices_a_workspace_change_in_the_wal() {
        let home = Sandbox::new();
        let session = "00000000-0000-4000-8000-000000000001";
        let folder = home.path(&format!("brain/{session}/.system_generated/logs"));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::create_dir_all(home.path("conversations")).unwrap();
        std::fs::write(format!("{folder}/transcript_full.jsonl"), "{}\n").unwrap();
        let db =
            rusqlite::Connection::open(home.path(&format!("conversations/{session}.db"))).unwrap();
        db.pragma_update(None, "journal_mode", "wal").unwrap();
        db.execute_batch("create table trajectory_metadata_blob(id text,data blob)")
            .unwrap();
        db.execute(
            "insert into trajectory_metadata_blob values('main',?1)",
            [b"\x0a\x10\x0a\x0efile:///shared"],
        )
        .unwrap();
        db.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(()))
            .unwrap();
        let file = antigravity::list(std::path::Path::new(&home.path("brain")))
            .pop()
            .unwrap();
        let mut private = PrivateSessions::default();
        private.visit(&file).unwrap();
        let screened = private.share(vec![file], &HashSet::new());
        let pending = &screened.shared[0];
        let checked = private.last_visit(pending).unwrap();
        assert!(checked.folders.contains("/shared"));
        db.execute(
            "update trajectory_metadata_blob set data=?1",
            [b"\x0a\x10\x0a\x0efile:///hidden"],
        )
        .unwrap();
        assert!(
            antigravity::folders(pending)
                .unwrap()
                .contains(&"/hidden".to_owned())
        );
        assert!(checked.has_moved_since(pending).unwrap());
    }
}
