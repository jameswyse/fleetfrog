use std::collections::HashSet;
use std::fs::DirEntry;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::config::is_uuid;
use crate::paths;
use crate::protocol::{HistoryTool, Recording};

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
        HistoryTool::ClaudeCode => Layout {
            variable: "CLAUDE_CONFIG_DIR",
            home: ".claude",
            folders: &["projects"],
        },
    }
}

fn session_folders(tool: HistoryTool) -> HashSet<PathBuf> {
    let Layout {
        variable,
        home,
        folders,
    } = layout(tool);
    let user = PathBuf::from(paths::home());
    let siblings = user
        .read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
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
        .flat_map(|home| folders.iter().map(move |folder| home.join(folder)))
        .filter_map(|folder| folder.canonicalize().ok())
        .filter(|folder| folder.is_dir())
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

pub fn list(tools: &[HistoryTool]) -> Vec<SessionFile> {
    let mut files = Vec::new();

    for &tool in tools {
        for root in session_folders(tool) {
            let mut folders = vec![root.clone()];

            while let Some(folder) = folders.pop() {
                for entry in folder.read_dir().into_iter().flatten().flatten() {
                    match entry.file_type() {
                        Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                        Ok(kind) if kind.is_file() => files.extend(read_file(&root, &entry, tool)),
                        _ => (),
                    }
                }
            }
        }
    }

    files.sort_by(|left, right| (right.modified, &left.path).cmp(&(left.modified, &right.path)));
    files
}
