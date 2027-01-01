use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::time::Duration;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;
use tokio::time::Instant;

use super::antigravity::Workspace;
use super::folder_places::{Places, places_of_remembered};
use super::origin::recorded_workspace;
use super::record::state_folder;
use super::sources::{self, Listing, SessionFile};
use super::transcript::{checked_prefix, digest, open, read_hashed_line};
use super::worked_folders::WorkedFolders;
use super::{are_all_in, in_background, permitted_tools};
use crate::cancel::Cancel;
use crate::files::replace_private;
use crate::paths;
use crate::private_folders::{self, Boundaries, PrivateFolders};
use crate::protocol::{HistoryOrigin, HistoryTool, ThreadSession};
use crate::silent_drives::{PLACES_ASKED_AT_ONCE, ask};
use aws_lc_rs::digest::{Context, SHA256};

const TIME_BETWEEN_CHECKS_PER_CHECK_TIME: u32 = 10;
const LONGEST_TIME_BETWEEN_CHECKS: Duration = Duration::from_secs(1);

type SessionId = (HistoryTool, String);

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Visited {
    tool: HistoryTool,
    session: String,
    size: u64,
    modified: i64,
    #[serde(default)]
    changed: Option<sources::Change>,
    #[serde(default)]
    prefix: Option<String>,
    inode: u64,
    offset: u64,
    #[serde(flatten)]
    worked: WorkedFolders,
    #[serde(default)]
    grok_revision: Option<String>,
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
    }

    fn is_settled(&self, file: &SessionFile, screened: &HashSet<SessionId>) -> bool {
        self.matches(file)
            && (!file.unsettled()
                || !file.needs_content_check() && screened.contains(&self.session()))
            && match self.tool {
                HistoryTool::Codex
                | HistoryTool::ClaudeCode
                | HistoryTool::Deepseek
                | HistoryTool::Pi => true,
                HistoryTool::KimiCode | HistoryTool::Antigravity => !self.worked.folders.is_empty(),
                HistoryTool::Opencode | HistoryTool::Zcode => true,
                HistoryTool::GrokBuild => self.grok_revision == grok_revision(file),
            }
    }

    pub fn rewound(self) -> Self {
        Self {
            size: 0,
            offset: 0,
            ..self
        }
    }

    pub(super) fn includes_row(&self, row: &Value) -> bool {
        self.worked.include_row(self.tool, row)
    }

    fn includes_origin(&self, origin: &HistoryOrigin) -> bool {
        self.parent == origin.parent
            && self.forked_from == origin.forked_from
            && origin
                .folder
                .as_ref()
                .is_none_or(|folder| self.worked.folders.contains(folder))
    }

    pub(super) fn includes(&self, workspace: &Workspace) -> bool {
        self.includes_origin(&workspace.origin)
            && workspace
                .folders
                .iter()
                .all(|folder| self.worked.folders.contains(folder))
    }

    pub fn has_moved_since(&self, file: &SessionFile) -> io::Result<bool> {
        self.has_moved_in(&file.reread()?)
    }

    fn has_moved_in(&self, now: &SessionFile) -> io::Result<bool> {
        if !self.includes(&recorded_workspace(now)?) {
            return Ok(true);
        }
        if !records_command_folders(now) {
            return Ok(false);
        }
        let same = self.grok_revision == grok_revision(now)
            && sources::matches_log(
                &now.path,
                self.inode,
                self.size,
                self.modified,
                self.changed,
            );
        self.log_has_moved(now, same)
    }

    fn log_has_moved(&self, file: &SessionFile, same_metadata: bool) -> io::Result<bool> {
        if same_metadata
            && !self
                .changed
                .is_some_and(sources::Change::needs_content_check)
        {
            return Ok(false);
        }
        if file.is_compressed() {
            return self.gains_a_folder(file, 0);
        }

        if self.offset > 0
            && checked_prefix(&file.path, self.offset, self.prefix.as_deref()).is_none()
        {
            return Ok(true);
        }

        self.gains_a_folder(file, self.offset)
    }

    fn gains_a_folder(&self, file: &SessionFile, mut offset: u64) -> io::Result<bool> {
        let mut worked = self.worked.clone();

        add_folders_from(file, &mut offset, None, &mut worked)?;
        Ok(worked != self.worked)
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Facts {
    #[serde(default)]
    checked_progress: bool,
    #[serde(default)]
    checked_main_checkouts: bool,
    #[serde(default)]
    checked_commands: bool,
    files: HashMap<String, Visited>,
    places: HashMap<String, BTreeSet<String>>,
    #[serde(default)]
    unclear: BTreeSet<String>,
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

fn records_command_folders(file: &SessionFile) -> bool {
    file.key.tool != HistoryTool::Pi
}

fn records_workspace_apart(tool: HistoryTool) -> bool {
    matches!(
        tool,
        HistoryTool::KimiCode | HistoryTool::Opencode | HistoryTool::Zcode | HistoryTool::GrokBuild
    )
}

fn grok_revision(file: &SessionFile) -> Option<String> {
    file.grok().map(|session| session.fingerprint().to_owned())
}

fn add_folders_from(
    file: &SessionFile,
    offset: &mut u64,
    mut prefix: Option<&mut Context>,
    worked: &mut WorkedFolders,
) -> io::Result<()> {
    worked.add_from_database(file)?;

    if file.opencode().is_some() || file.zcode().is_some() {
        return Ok(());
    }

    let mut input = open(&file.path, *offset)?;
    let mut buffer = Vec::new();

    while let Some(line) = read_hashed_line(&mut input, &mut buffer, prefix.as_deref_mut())? {
        *offset += line.length;

        if let Some(row) = line.row {
            worked.add_row(file.key.tool, &row);
        }
    }

    Ok(())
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
        let unsaved =
            !facts.checked_progress || !facts.checked_main_checkouts || !facts.checked_commands;
        if !facts.checked_main_checkouts {
            facts.unplaced.extend(facts.places.keys().cloned());
            facts.checked_main_checkouts = true;
        }
        for known in facts.files.values_mut() {
            let is_checked = match known.tool {
                HistoryTool::ClaudeCode => facts.checked_progress,
                HistoryTool::Pi => true,
                _ => facts.checked_commands,
            };

            if !is_checked {
                known.offset = 0;
                known.size = 0;
            }
        }
        facts.checked_progress = true;
        facts.checked_commands = true;

        Ok(Self {
            unsaved,
            saved_unplaced,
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

        if known.is_some_and(|known| {
            known.is_settled(file, &self.shared)
                && (!records_workspace_apart(file.key.tool)
                    || recorded_workspace(file).is_ok_and(|now| known.includes(&now)))
        }) {
            return Ok(());
        }

        let mut offset = 0;
        let mut prefix = None;
        let mut worked = known.map_or_else(WorkedFolders::default, |known| known.worked.clone());
        let Workspace {
            origin,
            folders: recorded,
        } = recorded_workspace(file)?;
        worked.folders.extend(recorded);
        worked.folders.extend(origin.folder);
        if records_command_folders(file) {
            if !file.is_compressed() {
                let earlier = known.filter(|known| {
                    known.inode == file.inode
                        && known.size <= file.size
                        && known.offset <= file.size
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
            add_folders_from(file, &mut offset, prefix.as_mut(), &mut worked)?;
        }

        let visited = Visited {
            tool: file.key.tool,
            session: file.key.recording.session.clone(),
            size: file.size,
            modified: file.modified,
            changed: file.changed,
            prefix: prefix.map(digest),
            inode: file.inode,
            offset,
            worked,
            grok_revision: grok_revision(file),
            parent: origin.parent,
            forked_from: origin.forked_from,
        };

        self.unsaved |= known.is_none_or(|known| {
            known.changed.is_none() && file.changed.is_some()
                || (&known.worked, &known.parent, &known.forked_from)
                    != (&visited.worked, &visited.parent, &visited.forked_from)
        });

        if known.is_none_or(|known| !known.matches(file) || known.worked != visited.worked) {
            self.facts
                .unplaced
                .extend(visited.worked.folders.iter().cloned());
            self.facts.unplaced.extend(
                visited
                    .worked
                    .command_places()
                    .into_iter()
                    .map(Cow::into_owned),
            );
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
        let unplaced: Vec<(String, BTreeSet<String>, bool)> = self
            .facts
            .unplaced
            .iter()
            .map(|folder| {
                let remembered = self.facts.places.get(folder).cloned();

                (
                    folder.clone(),
                    remembered.unwrap_or_default(),
                    self.saved_unplaced.contains(folder),
                )
            })
            .collect();
        let mut asked = stream::iter(unplaced)
            .map(|(folder, remembered, was_silent)| async move {
                let wanted = folder.clone();
                let find = move || places_of_remembered(&wanted, &remembered, was_silent);
                let found = ask(&folder, find).await.flatten();

                (folder, found)
            })
            .buffer_unordered(PLACES_ASKED_AT_ONCE);

        while let Some((folder, found)) = asked.next().await {
            let Ok(found) = found else {
                continue;
            };

            self.facts.unplaced.remove(&folder);

            match found {
                Places::Known(found) => {
                    let places = self.facts.places.entry(folder).or_default();
                    let known = places.len();

                    places.extend(found);
                    self.unsaved |= places.len() != known;
                }
                Places::Unclear => {
                    self.unsaved |= self.facts.unclear.insert(folder);
                }
                Places::Forgotten => (),
            }
        }

        self.unsaved |= self.facts.unplaced != self.saved_unplaced;
    }

    fn private(&self, boundaries: &Boundaries) -> HashSet<SessionId> {
        let mut folders: HashMap<SessionId, BTreeSet<&String>> = HashMap::new();
        let mut commands: HashMap<SessionId, BTreeSet<Cow<str>>> = HashMap::new();
        let mut children: HashMap<SessionId, Vec<SessionId>> = HashMap::new();
        let mut parents: HashMap<SessionId, Vec<SessionId>> = HashMap::new();

        for visited in self.facts.files.values() {
            let session = visited.session();

            folders
                .entry(session.clone())
                .or_default()
                .extend(&visited.worked.folders);
            commands
                .entry(session.clone())
                .or_default()
                .extend(visited.worked.command_places());

            for original in [visited.parent(), visited.original()].into_iter().flatten() {
                children.entry(original).or_default().push(session.clone());
            }
            if let Some(parent) = visited.parent() {
                parents.entry(session).or_default().push(parent);
            }
        }

        let is_private = |folder: &str| {
            self.facts.unplaced.contains(folder)
                || self.facts.unclear.contains(folder)
                || self
                    .facts
                    .places
                    .get(folder)
                    .is_none_or(|places| boundaries.hold(places))
        };
        let mut spreading: Vec<SessionId> = folders
            .iter()
            .filter(|(session, named)| {
                if self.out_of_date.contains(&session.0)
                    || commands[*session].iter().any(|place| is_private(place))
                {
                    true
                } else if named.is_empty() {
                    !parents
                        .get(session)
                        .is_some_and(|parents| parents.iter().any(|id| folders.contains_key(id)))
                } else {
                    named.iter().any(|folder| is_private(folder))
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
        let (kept, mut shared): (Vec<_>, Vec<_>) = files
            .into_iter()
            .partition(|file| private.contains(&session_of(file)));
        let kept: HashSet<_> = kept.into_iter().map(|file| file.key).collect();

        for file in &mut shared {
            if records_command_folders(file) {
                file.screened = self.last_visit(file).map(Into::into);
            }
        }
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

    pub(super) fn check_origin(&mut self, file: &SessionFile, origin: &HistoryOrigin) -> bool {
        if let Some(screened) = &file.screened
            && !screened.includes_origin(origin)
        {
            self.visit_again(file);
            return false;
        }
        true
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
    let mut sessions = match slot.take() {
        Some(sessions) => sessions,
        None => in_background(PrivateSessions::load).await?,
    };
    sessions.shared.clear();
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
    let has_unchecked_sessions = known.unsaved;

    if has_unchecked_sessions {
        return false;
    }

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
    use crate::history::antigravity;
    use crate::history::origin::read_origin;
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
        let mut worked = WorkedFolders::default();
        add_folders_from(&file, &mut offset, Some(&mut hash), &mut worked).unwrap();
        std::fs::write(&path, first.replace("shared", "hidden")).unwrap();
        assert!(worked.folders.contains("/shared"));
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
    fn a_new_kimi_origin_is_screened_again_even_when_the_log_is_unchanged() {
        let home = Sandbox::new();
        let state = home.path("work/session/state.json");
        std::fs::create_dir_all(home.path("work/session/agents/main")).unwrap();
        std::fs::write(home.path("work/session/agents/main/wire.jsonl"), "{}\n").unwrap();
        std::fs::write(&state, r#"{"cwd":"/first"}"#).unwrap();
        let mut file = crate::history::kimi::list(std::path::Path::new(&home.path("")))
            .pop()
            .unwrap();
        file.changed = None;
        let mut private = PrivateSessions::default();
        private.visit(&file).unwrap();
        let previous = private.share(vec![file.clone()], &HashSet::new());
        std::fs::write(state, r#"{"cwd":"/second"}"#).unwrap();
        let origin = read_origin(&file).unwrap();
        assert!(!private.check_origin(&previous.shared[0], &origin));
        private.visit(&file).unwrap();
        let next = private.share(vec![file], &HashSet::new());
        assert!(private.check_origin(&next.shared[0], &origin));
    }

    #[test]
    fn a_kimi_session_is_screened_again_when_only_its_state_changes() {
        let home = Sandbox::new();
        let state = home.path("work/session/state.json");
        std::fs::create_dir_all(home.path("work/session/agents/main")).unwrap();
        std::fs::write(
            home.path("work/session/agents/main/wire.jsonl"),
            "{\"environmentDisclosure\":{\"cwd\":\"/first\"}}\n",
        )
        .unwrap();
        std::fs::write(&state, r#"{"cwd":"/first"}"#).unwrap();
        let mut file = crate::history::kimi::list(std::path::Path::new(&home.path("")))
            .pop()
            .unwrap();
        file.changed = None;
        let mut private = PrivateSessions::default();
        private.visit(&file).unwrap();
        private.facts.unplaced.clear();
        let checked = private.last_visit(&file).unwrap();
        let moved = || checked.has_moved_since(&file).unwrap_or(true);
        assert!(checked.is_settled(&file, &HashSet::new()));

        for unusable in ["{", r#"{"cwd":"elsewhere"}"#] {
            std::fs::write(&state, unusable).unwrap();
            assert!(moved());
            assert!(private.visit(&file).is_err());
        }
        std::fs::write(&state, r#"{"cwd":"/second"}"#).unwrap();
        assert!(moved());
        private.visit(&file).unwrap();
        assert!(private.facts.unplaced.contains("/second"));
    }

    #[test]
    fn a_pending_pi_batch_notices_a_new_folder() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let header = |folder: &str| format!("{{\"type\":\"session\",\"cwd\":\"/{folder}\"}}\n");
        std::fs::write(&path, header("shared")).unwrap();
        let file = session_file(
            path.clone().into(),
            HistoryTool::Pi,
            Recording {
                session: "one".into(),
                subagent: None,
            },
            Source::Log,
        )
        .unwrap();
        let mut private = PrivateSessions::default();
        private.visit(&file).unwrap();
        let checked = private.last_visit(&file).unwrap();
        assert!(!checked.has_moved_since(&file).unwrap());
        std::fs::write(&path, header("hidden")).unwrap();
        assert!(checked.has_moved_since(&file).unwrap());
    }

    #[test]
    fn a_pending_database_batch_notices_a_new_folder() {
        use crate::history::{opencode_database, zcode_database};

        let home = Sandbox::new();

        for (file, database, table) in [
            (
                opencode_database::example(&home),
                "opencode.db",
                "session_v2",
            ),
            (zcode_database::example(&home), "zcode.db", "session"),
        ] {
            let mut private = PrivateSessions::default();
            private.visit(&file).unwrap();
            let checked = private.last_visit(&file).unwrap();
            assert!(!checked.has_moved_since(&file).unwrap());
            rusqlite::Connection::open(home.path(database))
                .unwrap()
                .execute(&format!("update {table} set directory='/hidden'"), [])
                .unwrap();
            assert!(checked.has_moved_since(&file).unwrap());
        }
    }

    #[test]
    fn a_pending_database_batch_notices_a_command_in_a_new_folder() {
        use crate::history::{opencode_database, zcode_database};

        for (example, database, change) in [
            (
                opencode_database::example as fn(&Sandbox) -> SessionFile,
                "opencode.db",
                "update session_part set data=json_set(data,'$.state.input.workdir','/hidden')
                  where type='tool'",
            ),
            (
                opencode_database::example,
                "opencode.db",
                r#"update session_message set data=json_set(data,'$.content',json(
                     '[{"type":"tool","state":{"input":{"workdir":"/hidden"}}}]'))
                   where type='assistant'"#,
            ),
            (
                opencode_database::example,
                "opencode.db",
                r#"update session_part set data=json_set(data,'$.state.metadata',json(
                     '{"toolCalls":[{"tool":"shell","input":{"workdir":"/hidden"}}]}'))
                   where type='tool'"#,
            ),
            (
                opencode_database::example,
                "opencode.db",
                r#"update session_message set data=json_set(data,'$.content',json(
                     '[{"type":"tool","state":{"metadata":{"toolCalls":[
                         {"tool":"shell","input":{"workdir":"/hidden"}}]}}}]'))
                   where type='assistant'"#,
            ),
            (
                zcode_database::example,
                "zcode.db",
                "update message set data=json_set(data,'$.path',json_object('cwd','/hidden'))",
            ),
        ] {
            let home = Sandbox::new();
            let file = example(&home);
            let mut private = PrivateSessions::default();
            private.visit(&file).unwrap();
            let checked = private.last_visit(&file).unwrap();
            assert!(!checked.has_moved_since(&file).unwrap());
            rusqlite::Connection::open(home.path(database))
                .unwrap()
                .execute(change, [])
                .unwrap();
            assert!(checked.has_moved_since(&file).unwrap(), "{change}");
            private.visit_again(&file);
            private.visit(&file).unwrap();
            assert!(private.facts.unplaced.contains("/hidden"), "{change}");
        }
    }

    #[test]
    fn a_pending_grok_batch_notices_a_new_run_that_only_the_index_records() {
        use crate::history::grok;

        let home = Sandbox::new();
        let agent = "agent-11111111-1111-4111-8111-111111111111";
        let transcripts = home.path(&format!("work/agent-transcripts/{agent}"));
        let store = home.path("work/sdk-agent-store/local");
        std::fs::create_dir_all(&transcripts).unwrap();
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(
            format!("{transcripts}/{agent}.jsonl"),
            include_str!("../../tests/fixtures/activity/grok-build.jsonl"),
        )
        .unwrap();
        let index = rusqlite::Connection::open(format!("{store}/index.db")).unwrap();
        index
            .execute_batch(include_str!("../../tests/fixtures/activity/grok-build.sql"))
            .unwrap();
        let listed = || {
            grok::list(std::path::Path::new(&home.path("")))
                .pop()
                .unwrap()
        };
        let mut private = PrivateSessions::default();
        let file = listed();
        private.visit(&file).unwrap();
        let checked = private.last_visit(&file).unwrap();
        let add_run = |id: &str, folder: &str| {
            index
                .execute_batch(&format!(
                    "insert into runs(agent_id,run_id,turn_number) values('{agent}','{id}',3);
                     insert into run_events values('{id}',1,json_object('message',json_object(
                       'type','tool_call','args',json_object('workingDirectory',{folder}))),null);"
                ))
                .unwrap();
        };

        assert!(!checked.has_moved_in(&listed()).unwrap());
        add_run("run-3", "null");
        assert!(!checked.has_moved_in(&listed()).unwrap());
        add_run("run-4", "'/hidden'");
        assert!(checked.has_moved_in(&listed()).unwrap());
    }

    #[test]
    fn reverting_a_private_rewrite_cannot_release_a_buffered_batch() {
        use crate::history::transcript::{Checkpoint, read};
        use crate::history::upload::{LARGEST_PLAIN_BATCH, Upload};
        use tokio::sync::mpsc;

        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let row = |folder: &str| {
            format!(
                "{{\"type\":\"user\",\"cwd\":\"/{folder}\",\"message\":{{\"role\":\"user\",\"content\":\"{folder}\"}}}}\n"
            )
        };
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
        let public = row("shared").repeat(3);
        std::fs::write(&path, &public).unwrap();
        let mut private = PrivateSessions::default();
        private.visit(&listed()).unwrap();
        let file = private
            .share(vec![listed()], &HashSet::new())
            .shared
            .pop()
            .unwrap();
        let from = Checkpoint::start(file.key.tool, None);
        let end = read(&file, &from, None, || false, |_| Ok(())).unwrap();
        let upload = Upload {
            file: file.clone(),
            resume: from.position.clone(),
            from: from.clone(),
            end,
        };
        std::fs::write(&path, row("hidden").repeat(3)).unwrap();
        let (limits, requested) = mpsc::channel(8);
        let (sender, mut buffered) = mpsc::channel(8);
        for _ in 0..8 {
            limits
                .try_send(crate::history::upload::BatchLimit {
                    pieces: 1,
                    ..LARGEST_PLAIN_BATCH
                })
                .unwrap();
        }
        drop(limits);
        let result = upload.read_batches(|| false, requested, sender);
        std::fs::write(&path, &public).unwrap();
        private.visit(&listed()).unwrap();
        assert!(
            !private
                .last_visit(&file)
                .unwrap()
                .has_moved_since(&file)
                .unwrap()
        );
        assert!(buffered.try_recv().is_err());
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::ResourceBusy);

        std::fs::write(&path, public + &row("second")).unwrap();
        let scan = |log| read(log, &from, None, || false, |_| Ok(()));
        assert_eq!(scan(&file).unwrap_err().kind(), io::ErrorKind::ResourceBusy);
        private.visit(&listed()).unwrap();
        let next = private.share(vec![listed()], &HashSet::new());
        assert_eq!(scan(&next.shared[0]).unwrap().events, 5);
    }

    #[test]
    fn a_pending_batch_uses_the_most_recently_screened_append() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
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
        let row = "{\"type\":\"user\",\"cwd\":\"/shared\"}\n";
        std::fs::write(&path, row).unwrap();
        let pending = listed();
        private.visit(&pending).unwrap();
        for length in 2..=5 {
            std::fs::write(&path, row.repeat(length)).unwrap();
            private.visit(&listed()).unwrap();
            let latest = private.last_visit(&pending).unwrap();
            assert_eq!(latest.offset, (length * row.len()) as u64);
            assert!(!latest.has_moved_since(&pending).unwrap());
        }
    }

    #[test]
    fn a_private_edit_in_the_same_clock_tick_blocks_the_batch() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let row = |folder: &str| format!("{{\"type\":\"user\",\"cwd\":\"/{folder}\"}}\n");
        std::fs::write(&path, row("shared")).unwrap();
        let mut file = session_file(
            path.clone().into(),
            HistoryTool::ClaudeCode,
            Recording {
                session: "one".into(),
                subagent: None,
            },
            Source::Log,
        )
        .unwrap();
        file.changed = Some(sources::Change::new(9_000_000_000, 9_500));
        let mut private = PrivateSessions::default();
        private.visit(&file).unwrap();
        let checked = private.last_visit(&file).unwrap();
        assert!(!checked.log_has_moved(&file, true).unwrap());
        std::fs::write(&path, row("hidden")).unwrap();
        assert!(checked.log_has_moved(&file, true).unwrap());
        private.visit(&file).unwrap();
        assert!(
            private
                .last_visit(&file)
                .unwrap()
                .worked
                .folders
                .contains("/hidden")
        );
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
        assert!(checked.worked.folders.contains("/shared"));
        db.execute(
            "update trajectory_metadata_blob set data=?1",
            [b"\x0a\x10\x0a\x0efile:///hidden"],
        )
        .unwrap();
        let mut current = antigravity::list(std::path::Path::new(&home.path("brain")))
            .pop()
            .unwrap();
        assert_eq!(
            antigravity::origin(&current).unwrap().folder.as_deref(),
            Some("/hidden")
        );
        let mut earlier = checked.clone();
        earlier.changed = current.changed;
        earlier.modified = current.modified;
        assert!(earlier.has_moved_since(&current).unwrap());
        current.screened = pending.screened.clone();
        assert!(antigravity::origin(&current).is_err());
        assert!(antigravity::Conversation::read(&current, &Default::default()).is_err());
        assert!(checked.has_moved_since(pending).is_err());
    }
}
