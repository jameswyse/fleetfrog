use std::collections::{BTreeSet, HashSet};
use std::fs::Metadata;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::{antigravity, antigravity_tasks, grok, kimi, opencode_database, zcode_database};
use crate::config::is_uuid;
use crate::paths;
use crate::protocol::{HistoryTool, Recording};
use crate::time::Utc;

const CODEX_EXTENSIONS: [&str; 4] = [".jsonl", ".jsonl.gz", ".jsonl.zst", ".jsonl.zstd"];
const SUBAGENT_ID_LENGTH: usize = 256;
pub(super) const ACTIVE_FOR: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionKey {
    pub tool: HistoryTool,
    pub recording: Recording,
}

#[derive(Clone, Debug)]
pub(super) enum Source {
    Log,
    AntigravityTasks(Arc<antigravity_tasks::Files>),
    GrokBuild(Arc<grok::Session>),
    Opencode(Arc<opencode_database::Session>),
    Zcode(Arc<zcode_database::Session>),
}

#[derive(Clone, Debug)]
pub struct SessionFile {
    pub path: String,
    pub key: SessionKey,
    pub size: u64,
    pub modified: i64,
    pub changed: Option<Change>,
    pub inode: u64,
    pub active: bool,
    pub(super) source: Source,
    pub(super) screened: Option<Arc<super::private_sessions::Visited>>,
}

impl SessionFile {
    pub(super) fn unsettled(&self) -> bool {
        self.changed.is_some_and(|change| change.unsettled)
    }

    pub(super) fn needs_content_check(&self) -> bool {
        self.changed.is_some_and(Change::needs_content_check)
    }

    pub(super) fn reread(&self) -> io::Result<SessionFile> {
        let source = match &self.source {
            Source::Opencode(session) => Source::Opencode(session.reread()?),
            Source::Zcode(session) => Source::Zcode(session.reread()?),
            Source::GrokBuild(_) => {
                return list(&[self.key.tool])
                    .files
                    .into_iter()
                    .find(|file| file.path == self.path)
                    .ok_or_else(|| io::ErrorKind::NotFound.into());
            }
            source => source.clone(),
        };

        Ok(SessionFile {
            source,
            ..self.clone()
        })
    }

    pub fn is_compressed(&self) -> bool {
        !self.path.ends_with(".jsonl")
    }

    pub(super) fn grok(&self) -> Option<&grok::Session> {
        match &self.source {
            Source::GrokBuild(session) => Some(session),
            _ => None,
        }
    }

    pub(super) fn zcode(&self) -> Option<&zcode_database::Session> {
        match &self.source {
            Source::Zcode(session) => Some(session),
            _ => None,
        }
    }

    pub(super) fn opencode(&self) -> Option<&opencode_database::Session> {
        match &self.source {
            Source::Opencode(session) => Some(session),
            _ => None,
        }
    }
}

#[derive(Default)]
pub struct Listing {
    pub files: Vec<SessionFile>,
    pub out_of_date: HashSet<HistoryTool>,
    pub whole: HashSet<HistoryTool>,
    pub unread: HashSet<HistoryTool>,
}

impl FromIterator<Listing> for Listing {
    fn from_iter<Listings: IntoIterator<Item = Listing>>(listings: Listings) -> Self {
        let mut all = Self::default();

        for listing in listings {
            all.files.extend(listing.files);
            all.out_of_date.extend(listing.out_of_date);
            all.whole.extend(listing.whole);
            all.unread.extend(listing.unread);
        }

        all
    }
}

struct Layout {
    variable: Option<&'static str>,
    home: &'static str,
    folders: &'static [&'static str],
}

fn layout(tool: HistoryTool) -> Layout {
    match tool {
        HistoryTool::Codex => Layout {
            variable: Some("CODEX_HOME"),
            home: ".codex",
            folders: &["sessions", "archived_sessions"],
        },
        HistoryTool::GrokBuild => Layout {
            variable: None,
            home: ".cursor",
            folders: &["projects"],
        },
        HistoryTool::Deepseek => Layout {
            variable: Some("DSH_HOME"),
            home: ".dsh",
            folders: &["sessions"],
        },
        HistoryTool::Pi => Layout {
            variable: Some("PI_CODING_AGENT_DIR"),
            home: ".pi/agent",
            folders: &["sessions"],
        },
        HistoryTool::Zcode => Layout {
            variable: None,
            home: ".zcode",
            folders: &[],
        },
        HistoryTool::Opencode => Layout {
            variable: None,
            home: ".local/share/opencode",
            folders: &[],
        },
        HistoryTool::KimiCode => Layout {
            variable: Some("KIMI_CODE_HOME"),
            home: ".kimi-code",
            folders: &["sessions"],
        },
        HistoryTool::Antigravity => Layout {
            variable: None,
            home: ".gemini/antigravity-cli",
            folders: &["brain"],
        },
        HistoryTool::ClaudeCode => Layout {
            variable: Some("CLAUDE_CONFIG_DIR"),
            home: ".claude",
            folders: &["projects"],
        },
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ToolHome {
    pub tool: HistoryTool,
    pub path: PathBuf,
}

impl ToolHome {
    pub fn usual(tool: HistoryTool) -> ToolHome {
        ToolHome {
            tool,
            path: Path::new(&paths::home()).join(layout(tool).home),
        }
    }

    pub fn variable(&self) -> Option<&'static str> {
        layout(self.tool).variable
    }

    pub fn is_default(&self) -> bool {
        *self == ToolHome::usual(self.tool)
    }

    fn session_folders(&self) -> impl Iterator<Item = PathBuf> {
        layout(self.tool)
            .folders
            .iter()
            .filter_map(|folder| self.path.join(folder).canonicalize().ok())
            .filter(|folder| folder.is_dir())
    }
}

fn folder_setting(variable: &str) -> Option<PathBuf> {
    let folder = std::env::var_os(variable).filter(|folder| !folder.is_empty())?;

    Some(match folder.to_str() {
        Some(folder) => paths::expand_home(folder, &paths::home()).into(),
        None => folder.into(),
    })
}

fn t3_code_homes(user: &Path) -> impl Iterator<Item = PathBuf> {
    folder_setting("T3CODE_HOME")
        .into_iter()
        .chain([user.join(".t3")])
}

pub(super) fn tool_homes(tool: HistoryTool) -> impl Iterator<Item = ToolHome> {
    let Layout { variable, home, .. } = layout(tool);
    let user = PathBuf::from(paths::home());
    let antigravity_homes = (tool == HistoryTool::Antigravity)
        .then(|| antigravity::homes(&user, t3_code_homes(&user)))
        .into_iter()
        .flatten();
    let siblings = user
        .read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(move |entry| {
            variable.is_some()
                && entry
                    .file_name()
                    .to_str()
                    .and_then(|name| name.strip_prefix(home))
                    .is_some_and(|rest| rest.starts_with(['-', '_']))
        });

    variable
        .and_then(folder_setting)
        .into_iter()
        .chain([user.join(home)])
        .chain(siblings.map(|entry| entry.path()))
        .chain(antigravity_homes)
        .map(move |path| ToolHome { tool, path })
}

pub fn codex_homes() -> Vec<PathBuf> {
    tool_homes(HistoryTool::Codex)
        .map(|home| home.path)
        .filter(|path| path.is_dir())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn separate_session_folder(tool: HistoryTool) -> Option<PathBuf> {
    (tool == HistoryTool::Pi)
        .then(|| folder_setting("PI_CODING_AGENT_SESSION_DIR"))
        .flatten()
        .and_then(|folder| folder.canonicalize().ok())
        .filter(|folder| folder.is_dir())
}

fn session_folders(tool: HistoryTool) -> HashSet<PathBuf> {
    tool_homes(tool)
        .flat_map(|home| home.session_folders().collect::<Vec<_>>())
        .chain(separate_session_folder(tool))
        .collect()
}

pub fn folders_with_sessions(tool: HistoryTool) -> HashSet<PathBuf> {
    match tool {
        HistoryTool::Opencode => opencode_database::data_folders()
            .filter_map(|folder| folder.canonicalize().ok())
            .collect(),
        HistoryTool::Zcode => Path::new(&paths::home())
            .join(".zcode/cli/db")
            .canonicalize()
            .into_iter()
            .collect(),
        _ => session_folders(tool),
    }
}

pub(super) fn hashed_key(name: &str) -> String {
    let hash = crate::sha256_hex(name.as_bytes());
    let variant = 8 | (hash.as_bytes()[16] as char).to_digit(16).unwrap() & 3;

    format!(
        "{}-{}-8{}-{variant:x}{}-{}",
        &hash[..8],
        &hash[8..12],
        &hash[13..16],
        &hash[17..20],
        &hash[20..32]
    )
}

fn codex_recording(relative: &Path) -> Option<Recording> {
    let name = relative.file_name()?.to_str()?;
    let stem = CODEX_EXTENSIONS
        .iter()
        .find_map(|extension| name.strip_suffix(extension))?;
    let session = stem.get(stem.len().checked_sub(36)?..)?;

    is_uuid(session).then(|| Recording {
        session: session.to_ascii_lowercase(),
        subagent: None,
    })
}

fn claude_recording(relative: &Path) -> Option<Recording> {
    let parts: Vec<&str> = relative
        .iter()
        .map(|part| part.to_str())
        .collect::<Option<_>>()?;
    let (session, subagent) = match parts.as_slice() {
        [_, file] => (file.strip_suffix(".jsonl")?, None),
        [_, session, "subagents", .., file] => {
            let agent = file.strip_prefix("agent-")?.strip_suffix(".jsonl")?;
            let named = !agent.is_empty()
                && agent.len() <= SUBAGENT_ID_LENGTH
                && agent
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte));

            (*session, Some(named.then(|| agent.to_string())?))
        }
        _ => return None,
    };

    is_uuid(session).then(|| Recording {
        session: session.to_ascii_lowercase(),
        subagent,
    })
}

fn modified(metadata: &Metadata) -> i64 {
    metadata.mtime() * 1_000_000_000 + metadata.mtime_nsec()
}

pub(super) fn file_stamp(path: &Path) -> Option<(u64, i64)> {
    path.symlink_metadata()
        .ok()
        .filter(Metadata::is_file)
        .map(|metadata| (metadata.size(), modified(&metadata)))
}

pub(super) fn matches_log(
    path: &str,
    inode: u64,
    size: u64,
    modified_at: i64,
    change: Option<Change>,
) -> bool {
    Path::new(path).symlink_metadata().is_ok_and(|now| {
        now.is_file()
            && now.ino() == inode
            && now.len() == size
            && modified(&now) == modified_at
            && change.is_some_and(|value| value.log == changed(&now))
    })
}

fn is_active(metadata: &Metadata) -> bool {
    metadata
        .modified()
        .is_ok_and(|modified| modified.elapsed().map_or(true, |quiet| quiet < ACTIVE_FOR))
}

fn changed(metadata: &Metadata) -> i64 {
    metadata.ctime() * 1_000_000_000 + metadata.ctime_nsec()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    log: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    database: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wal: Option<i64>,
    unsettled: bool,
}

impl Change {
    pub(super) fn new(log: i64, now: i64) -> Self {
        Self {
            log,
            database: None,
            wal: None,
            unsettled: Self::recent(log, now),
        }
    }

    fn recent(time: i64, now: i64) -> bool {
        time <= 0 || time / 1_000_000 >= now - 2_000
    }

    pub(super) fn same_times(self, other: Self) -> bool {
        (self.log, self.database, self.wal) == (other.log, other.database, other.wal)
    }

    pub(super) fn needs_content_check(self) -> bool {
        self.unsettled
            && [Some(self.log), self.database, self.wal]
                .into_iter()
                .flatten()
                .any(|time| time % 1_000_000 == 0)
    }
}

impl SessionFile {
    pub(super) fn same_companions(&self, earlier: Option<Change>) -> bool {
        self.key.tool != HistoryTool::Antigravity
            || self
                .changed
                .zip(earlier)
                .is_some_and(|(now, then)| (now.database, now.wal) == (then.database, then.wal))
    }

    pub(super) fn changed_with(mut self, path: &Path) -> Self {
        if let Some(change) = &mut self.changed
            && let Ok(companion) = path.symlink_metadata()
            && companion.is_file()
            && companion.len() > 0
        {
            self.modified = self.modified.max(modified(&companion));
            self.active |= is_active(&companion);
            let time = changed(&companion);
            change.unsettled |= Change::recent(time, Utc::now().millis());
            if path.as_os_str().as_encoded_bytes().ends_with(b"-wal") {
                change.wal = Some(time);
            } else {
                change.database = Some(time);
            }
        }
        self
    }
}

pub(super) fn session_file(
    path: PathBuf,
    tool: HistoryTool,
    recording: Recording,
    source: Source,
) -> Option<SessionFile> {
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }

    Some(SessionFile {
        changed: Some(Change::new(changed(&metadata), Utc::now().millis())),
        path: path.into_os_string().into_string().ok()?,
        key: SessionKey { tool, recording },
        size: metadata.size(),
        modified: modified(&metadata),
        inode: metadata.ino(),
        active: is_active(&metadata),
        source,
        screened: None,
    })
}

struct Walk {
    files: Vec<SessionFile>,
    whole: bool,
}

fn read_folder(root: &Path, tool: HistoryTool) -> Walk {
    let unchecked = |files| Walk {
        files,
        whole: false,
    };
    let recording = match tool {
        HistoryTool::Codex => codex_recording,
        HistoryTool::ClaudeCode => claude_recording,
        HistoryTool::Deepseek => super::deepseek::recording,
        HistoryTool::Pi => super::pi::recording,
        HistoryTool::GrokBuild => return unchecked(grok::list(root)),
        HistoryTool::KimiCode => return unchecked(kimi::list(root)),
        HistoryTool::Antigravity => return unchecked(antigravity::list(root)),
        HistoryTool::Opencode | HistoryTool::Zcode => return unchecked(Vec::new()),
    };
    let mut files = Vec::new();
    let mut whole = true;
    let mut folders = vec![root.to_path_buf()];

    while let Some(folder) = folders.pop() {
        let claude_session = tool == HistoryTool::ClaudeCode
            && folder.parent().and_then(Path::parent) == Some(root)
            && folder
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(is_uuid);

        let Ok(entries) = folder.read_dir() else {
            whole = false;
            continue;
        };

        for entry in entries {
            let Ok(entry) = entry else {
                whole = false;
                continue;
            };

            match entry.file_type() {
                Ok(kind) if kind.is_dir() => {
                    if !claude_session || entry.file_name() != "tool-results" {
                        folders.push(entry.path());
                    }
                }
                Ok(kind) if kind.is_file() => {
                    let path = entry.path();
                    if let Ok(relative) = path.strip_prefix(root)
                        && let Some(id) = recording(relative)
                    {
                        match session_file(path, tool, id, Source::Log) {
                            Some(file) => files.push(file),
                            None => whole = false,
                        }
                    }
                }
                Ok(_) => (),
                Err(_) => whole = false,
            }
        }
    }

    Walk { files, whole }
}

fn is_there_or_absent(path: &Path) -> bool {
    match path.symlink_metadata() {
        Ok(_) => path.metadata().is_ok(),
        Err(error) => matches!(
            error.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
        ),
    }
}

fn are_session_folders_certain(tool: HistoryTool) -> bool {
    let separate = (tool == HistoryTool::Pi)
        .then(|| folder_setting("PI_CODING_AGENT_SESSION_DIR"))
        .flatten();

    Path::new(&paths::home()).read_dir().is_ok()
        && tool_homes(tool).all(|home| {
            is_there_or_absent(&home.path)
                && layout(tool)
                    .folders
                    .iter()
                    .all(|folder| is_there_or_absent(&home.path.join(folder)))
        })
        && separate.is_none_or(|folder| is_there_or_absent(&folder))
}

fn keeps_one_log_for_each_session(tool: HistoryTool) -> bool {
    matches!(
        tool,
        HistoryTool::Codex | HistoryTool::ClaudeCode | HistoryTool::Deepseek | HistoryTool::Pi
    )
}

fn list_logs(tool: HistoryTool) -> Listing {
    let certain = are_session_folders_certain(tool);
    let walks: Vec<Walk> = session_folders(tool)
        .iter()
        .map(|folder| read_folder(folder, tool))
        .collect();
    let read = certain && walks.iter().all(|walk| walk.whole);
    let only = |holds: bool| holds.then_some(tool).into_iter().collect();

    Listing {
        whole: only(read && !walks.is_empty()),
        unread: only(!read && keeps_one_log_for_each_session(tool)),
        files: walks.into_iter().flat_map(|walk| walk.files).collect(),
        ..Listing::default()
    }
}

pub fn list(tools: &[HistoryTool]) -> Listing {
    let mut listing: Listing = tools
        .iter()
        .map(|&tool| match tool {
            HistoryTool::Opencode => opencode_database::list(),
            HistoryTool::Zcode => zcode_database::list(),
            _ => list_logs(tool),
        })
        .collect();

    listing
        .files
        .sort_by(|left, right| (right.modified, &left.path).cmp(&(left.modified, &right.path)));
    listing
}

pub fn homes_used_since(tools: &[HistoryTool], since: Utc) -> BTreeSet<ToolHome> {
    tools
        .iter()
        .flat_map(|&tool| tool_homes(tool))
        .filter(|home| {
            home.session_folders()
                .flat_map(|folder| read_folder(&folder, home.tool).files)
                .any(|file| file.modified / 1_000_000 >= since.millis())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn a_rewritten_companion_changes_the_log_stamp_even_with_the_old_modification_time() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        std::fs::write(&path, "log").unwrap();
        let log = session_file(
            path.into(),
            HistoryTool::Antigravity,
            Recording {
                session: "session".into(),
                subagent: None,
            },
            Source::Log,
        )
        .unwrap();
        let db = PathBuf::from(home.path("session.db"));
        std::fs::write(&db, "one").unwrap();
        let before = log.clone().changed_with(&db);
        let modified = std::fs::metadata(&db).unwrap().modified().unwrap();
        std::fs::write(&db, "two").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&db)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let after = log.changed_with(&db);
        assert_eq!(before.modified, after.modified);
        assert_ne!(before.changed, after.changed);
    }

    #[test]
    fn a_change_is_rechecked_until_the_clock_has_moved_past_it() {
        let now = 10_000;
        for changed in [0, 8_000_000_000, 9_991_234_567, i64::MAX] {
            assert!(Change::new(changed, now).unsettled);
        }
        assert!(!Change::new(7_000_000_000, now).unsettled);
        assert!(!Change::new(7_000_000_000, now).needs_content_check());
        assert!(!Change::new(9_991_234_567, now).needs_content_check());
    }

    #[test]
    fn each_walk_finds_new_and_moved_claude_logs_without_following_links() {
        let home = Sandbox::new();
        let root = PathBuf::from(home.path("projects"));
        let id = "11111111-1111-4111-8111-111111111111";
        let session = root.join("tool-results").join(id);
        let results = session.join("tool-results");
        let children = session.join("subagents");
        let list = || read_folder(&root, HistoryTool::ClaudeCode).files;

        fs::create_dir_all(&results).unwrap();
        fs::create_dir(&children).unwrap();
        fs::write(results.join("agent-out.jsonl"), "").unwrap();
        assert!(list().is_empty());

        fs::write(session.with_extension("jsonl"), "").unwrap();
        fs::rename(&results, children.join("tool-results")).unwrap();
        let nested = children.join("workflows/new");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("agent-new.jsonl"), "").unwrap();
        symlink(&nested, children.join("linked")).unwrap();
        symlink(
            nested.join("agent-new.jsonl"),
            children.join("agent-link.jsonl"),
        )
        .unwrap();

        let mut found: Vec<_> = list()
            .into_iter()
            .map(|file| file.key.recording.subagent)
            .collect();
        found.sort();
        assert_eq!(found, [None, Some("new".into()), Some("out".into())]);
    }
}
