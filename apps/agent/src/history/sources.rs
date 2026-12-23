use std::collections::{BTreeSet, HashSet};
use std::fs::DirEntry;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::config::is_uuid;
use crate::paths;
use crate::protocol::{HistoryTool, Recording};
use crate::time::Utc;

const CODEX_EXTENSIONS: [&str; 4] = [".jsonl", ".jsonl.gz", ".jsonl.zst", ".jsonl.zstd"];
const SUBAGENT_ID_LENGTH: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionKey {
    pub tool: HistoryTool,
    pub recording: Recording,
}

#[derive(Clone, Debug)]
pub struct SessionFile {
    pub path: String,
    pub key: SessionKey,
    pub size: u64,
    pub modified: i64,
    pub inode: u64,
}

impl SessionFile {
    pub fn is_compressed(&self) -> bool {
        !self.path.ends_with(".jsonl")
    }
}

struct Layout {
    variable: &'static str,
    home: &'static str,
    folders: &'static [&'static str],
}

fn layout(tool: HistoryTool) -> Layout {
    match tool {
        HistoryTool::Codex => Layout {
            variable: "CODEX_HOME",
            home: ".codex",
            folders: &["sessions", "archived_sessions"],
        },
        HistoryTool::Deepseek => Layout {
            variable: "DSH_HOME",
            home: ".dsh",
            folders: &["sessions"],
        },
        HistoryTool::ClaudeCode => Layout {
            variable: "CLAUDE_CONFIG_DIR",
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
    pub fn variable(&self) -> &'static str {
        layout(self.tool).variable
    }

    pub fn is_default(&self) -> bool {
        self.path == Path::new(&paths::home()).join(layout(self.tool).home)
    }

    fn session_folders(&self) -> impl Iterator<Item = PathBuf> {
        layout(self.tool)
            .folders
            .iter()
            .filter_map(|folder| self.path.join(folder).canonicalize().ok())
            .filter(|folder| folder.is_dir())
    }
}

fn tool_homes(tool: HistoryTool) -> impl Iterator<Item = ToolHome> {
    let Layout { variable, home, .. } = layout(tool);
    let user = PathBuf::from(paths::home());
    let siblings = user
        .read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(move |entry| {
            entry
                .file_name()
                .to_str()
                .and_then(|name| name.strip_prefix(home))
                .is_some_and(|rest| rest.starts_with(['-', '_']))
        });

    std::env::var_os(variable)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain([user.join(home)])
        .chain(siblings.map(|entry| entry.path()))
        .map(move |path| ToolHome { tool, path })
}

fn session_folders(tool: HistoryTool) -> HashSet<PathBuf> {
    tool_homes(tool)
        .flat_map(|home| home.session_folders().collect::<Vec<_>>())
        .collect()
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

fn read_file(root: &Path, entry: &DirEntry, tool: HistoryTool) -> Option<SessionFile> {
    let path = entry.path();
    let relative = path.strip_prefix(root).ok()?;
    let recording = match tool {
        HistoryTool::Codex => codex_recording(relative),
        HistoryTool::ClaudeCode => claude_recording(relative),
        HistoryTool::Deepseek => super::deepseek::recording(relative),
    }?;
    let metadata = entry.metadata().ok()?;

    Some(SessionFile {
        path: path.into_os_string().into_string().ok()?,
        key: SessionKey { tool, recording },
        size: metadata.size(),
        modified: metadata.mtime() * 1_000_000_000 + metadata.mtime_nsec(),
        inode: metadata.ino(),
    })
}

fn read_folder(root: &Path, tool: HistoryTool) -> Vec<SessionFile> {
    let mut files = Vec::new();
    let mut folders = vec![root.to_path_buf()];

    while let Some(folder) = folders.pop() {
        for entry in folder.read_dir().into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                Ok(kind) if kind.is_file() => files.extend(read_file(root, &entry, tool)),
                _ => (),
            }
        }
    }

    files
}

pub fn list(tools: &[HistoryTool]) -> Vec<SessionFile> {
    let mut files: Vec<SessionFile> = tools
        .iter()
        .flat_map(|&tool| {
            session_folders(tool)
                .into_iter()
                .flat_map(move |folder| read_folder(&folder, tool))
        })
        .collect();

    files.sort_by(|left, right| (right.modified, &left.path).cmp(&(left.modified, &right.path)));
    files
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
