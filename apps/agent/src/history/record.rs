use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

use serde::{Deserialize, Serialize};

use super::sources::SessionFile;
use super::transcript::Checkpoint;
use crate::config::AgentConfig;
use crate::protocol::{HistoryPosition, Recording};
use crate::{instance, paths};

const PARSER_VERSION: u32 = 1;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    size: u64,
    modified: i64,
    inode: u64,
    pub end: Checkpoint,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Pairing {
    parser: u32,
    hub: String,
    machine: String,
}

#[derive(Serialize, Deserialize)]
struct GrokUpload {
    position: HistoryPosition,
    runs: BTreeSet<String>,
    has_folder: bool,
}

fn recording_key(recording: &Recording) -> String {
    format!(
        "{}:{}",
        recording.session,
        recording.subagent.as_deref().unwrap_or_default()
    )
}

#[derive(Serialize, Deserialize)]
pub struct Record {
    pairing: Pairing,
    files: HashMap<String, Entry>,
    #[serde(default)]
    grok_uploads: HashMap<String, GrokUpload>,
}

fn record_path() -> String {
    let (base, name) = if cfg!(target_os = "macos") {
        (
            paths::join(&paths::home(), "Library/Application Support"),
            "FleetFrog",
        )
    } else {
        (
            paths::env("XDG_STATE_HOME")
                .unwrap_or_else(|| paths::join(&paths::home(), ".local/state")),
            "fleetfrog",
        )
    };

    paths::join(
        &paths::join(&base, &instance::named(name)),
        "collected-sessions.json",
    )
}

impl Record {
    pub fn load(config: &AgentConfig) -> Record {
        let pairing = Pairing {
            parser: PARSER_VERSION,
            hub: config.agent_url.clone(),
            machine: config.machine_id.clone(),
        };

        std::fs::read(record_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok())
            .filter(|record| record.pairing == pairing)
            .unwrap_or(Record {
                pairing,
                files: HashMap::new(),
                grok_uploads: HashMap::new(),
            })
    }

    pub fn encode(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("the session record encodes as JSON")
    }

    pub fn save(encoded: &[u8]) -> std::io::Result<()> {
        let path = record_path();
        let staged = format!("{path}.{}.tmp", crate::random_suffix());

        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(paths::dirname(&path))?;

        let saved = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staged)
            .and_then(|mut file| file.write_all(encoded))
            .and_then(|()| std::fs::rename(&staged, &path));

        if saved.is_err() {
            let _ = std::fs::remove_file(&staged);
        }

        saved
    }

    pub fn current(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.files
            .get(&file.path)
            .filter(|entry| {
                (entry.size, entry.modified, entry.inode) == (file.size, file.modified, file.inode)
                    && entry.end.matches_index(file)
            })
            .map(|entry| &entry.end)
    }

    pub fn can_replace(&self, file: &SessionFile, position: &HistoryPosition) -> bool {
        let Some(session) = &file.grok else {
            return true;
        };
        match self.grok_uploads.get(&recording_key(&file.key.recording)) {
            Some(upload) if upload.position == *position => {
                (!upload.has_folder || session.folder.is_some())
                    && upload.runs.is_subset(&session.reported_runs())
            }
            _ => !session.incomplete,
        }
    }

    pub fn acknowledge(&mut self, file: &SessionFile, position: &HistoryPosition) {
        if let Some(session) = &file.grok {
            self.grok_uploads.insert(
                recording_key(&file.key.recording),
                GrokUpload {
                    position: position.clone(),
                    runs: session.reported_runs(),
                    has_folder: session.folder.is_some(),
                },
            );
        }
    }

    pub fn earlier(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.files
            .get(&file.path)
            .filter(|entry| entry.inode == file.inode)
            .map(|entry| &entry.end)
    }

    pub fn insert(&mut self, file: &SessionFile, end: Checkpoint) {
        self.files.insert(
            file.path.clone(),
            Entry {
                size: file.size,
                modified: file.modified,
                inode: file.inode,
                end,
            },
        );
    }

    pub fn keep_only(&mut self, files: &[SessionFile]) {
        let present: std::collections::HashSet<&str> =
            files.iter().map(|file| file.path.as_str()).collect();

        self.files.retain(|path, _| present.contains(path.as_str()));

        let mut recordings = std::collections::HashSet::new();
        for file in files {
            if let Some(session) = &file.grok {
                if session.incomplete {
                    return;
                }
                recordings.insert(recording_key(&file.key.recording));
            }
        }
        if !recordings.is_empty() {
            self.grok_uploads.retain(|key, _| recordings.contains(key));
        }
    }
}
