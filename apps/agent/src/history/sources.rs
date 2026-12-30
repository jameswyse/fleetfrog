use std::collections::{BTreeSet, HashSet};
use std::fs::Metadata;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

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
    pub changed: Option<String>,
    pub inode: u64,
    pub active: bool,
    pub(super) source: Source,
}

impl SessionFile {
    pub(super) fn has_stamp(&self) -> bool {
        self.changed.is_some() || matches!(self.source, Source::Opencode(_) | Source::Zcode(_))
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
}

impl FromIterator<Listing> for Listing {
    fn from_iter<Listings: IntoIterator<Item = Listing>>(listings: Listings) -> Self {
        let mut all = Self::default();

        for listing in listings {
            all.files.extend(listing.files);
            all.out_of_date.extend(listing.out_of_date);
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

fn is_active(metadata: &Metadata) -> bool {
    metadata
        .modified()
        .is_ok_and(|modified| modified.elapsed().map_or(true, |quiet| quiet < ACTIVE_FOR))
}

fn change_stamp(path: &str, size: u64, changed: i64, now: i64) -> Option<String> {
    if changed > 0 && changed % 1_000_000 != 0 && changed / 1_000_000 < now - 20 {
        Some(changed.to_string())
    } else {
        super::transcript::prefix_hash(path, size)
            .ok()
            .map(super::transcript::digest)
    }
}

fn stamp(path: &str, metadata: &Metadata) -> Option<String> {
    let changed = metadata.ctime() * 1_000_000_000 + metadata.ctime_nsec();
    change_stamp(path, metadata.len(), changed, Utc::now().millis())
}

impl SessionFile {
    pub(super) fn same_companions(&self, earlier: Option<&str>) -> bool {
        fn companions(stamp: &str) -> Option<&str> {
            stamp.split_once('/').map(|(_, companions)| companions)
        }

        self.key.tool != HistoryTool::Antigravity
            || self.changed.as_deref().and_then(companions) == earlier.and_then(companions)
    }

    pub(super) fn changed_with(mut self, path: &Path) -> Self {
        if let Ok(companion) = path.symlink_metadata()
            && companion.is_file()
            && companion.len() > 0
        {
            self.modified = self.modified.max(modified(&companion));
            self.active |= is_active(&companion);
            self.changed = self.changed.and_then(|base| {
                let other = stamp(path.to_str()?, &companion)?;
                Some(format!("{base}/{}/{other}", path.extension()?.to_str()?))
            });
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
        changed: stamp(path.to_str()?, &metadata),
        path: path.into_os_string().into_string().ok()?,
        key: SessionKey { tool, recording },
        size: metadata.size(),
        modified: modified(&metadata),
        inode: metadata.ino(),
        active: is_active(&metadata),
        source,
    })
}

fn read_folder(root: &Path, tool: HistoryTool) -> Vec<SessionFile> {
    let recording = match tool {
        HistoryTool::Codex => codex_recording,
        HistoryTool::ClaudeCode => claude_recording,
        HistoryTool::Deepseek => super::deepseek::recording,
        HistoryTool::Pi => super::pi::recording,
        HistoryTool::GrokBuild => return grok::list(root),
        HistoryTool::KimiCode => return kimi::list(root),
        HistoryTool::Antigravity => return antigravity::list(root),
        HistoryTool::Opencode | HistoryTool::Zcode => return Vec::new(),
    };
    let mut files = Vec::new();
    let mut folders = vec![root.to_path_buf()];

    while let Some(folder) = folders.pop() {
        for entry in folder.read_dir().into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                Ok(kind) if kind.is_file() => {
                    let path = entry.path();
                    if let Ok(relative) = path.strip_prefix(root)
                        && let Some(id) = recording(relative)
                    {
                        files.extend(session_file(path, tool, id, Source::Log));
                    }
                }
                _ => (),
            }
        }
    }

    files
}

pub fn list(tools: &[HistoryTool]) -> Listing {
    let mut listing: Listing = tools
        .iter()
        .map(|&tool| match tool {
            HistoryTool::Opencode => opencode_database::list(),
            HistoryTool::Zcode => zcode_database::list(),
            _ => Listing {
                files: session_folders(tool)
                    .iter()
                    .flat_map(|folder| read_folder(folder, tool))
                    .collect(),
                ..Listing::default()
            },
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
                .flat_map(|folder| read_folder(&folder, home.tool))
                .any(|file| file.modified / 1_000_000 >= since.millis())
        })
        .collect()
}

#[cfg(test)]
mod tests {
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
    fn coarse_recent_and_future_times_check_the_content_at_listing() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let now = 10_000;
        for changed in [0, 1_000_000_000, 1_234_000_000, 9_991_234_567, i64::MAX] {
            std::fs::write(&path, "one").unwrap();
            let first = change_stamp(&path, 3, changed, now).unwrap();
            assert_eq!(change_stamp(&path, 3, changed, now).unwrap(), first);
            std::fs::write(&path, "two").unwrap();
            assert_ne!(change_stamp(&path, 3, changed, now).unwrap(), first);
            assert_ne!(
                change_stamp(&path, 3, changed, now + 60_000).unwrap(),
                first
            );
        }
    }
}
