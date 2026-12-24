use std::collections::{BTreeSet, HashMap};
use std::os::unix::fs::DirBuilderExt;

use serde::{Deserialize, Serialize};

use super::sources::SessionFile;
use super::transcript::Checkpoint;
use crate::config::AgentConfig;
use crate::files::replace_private;
use crate::protocol::{HistoryPosition, Recording};
use crate::{instance, paths};

const PARSER_VERSION: u32 = 2;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    #[serde(default)]
    parser: u32,
    size: u64,
    modified: i64,
    inode: u64,
    pub end: Checkpoint,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sent: Option<Box<Checkpoint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    described: Option<Box<Checkpoint>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    unchecked: bool,
}

pub struct Scan {
    pub end: Checkpoint,
    pub continued: bool,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Pairing {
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

        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(paths::dirname(&path))?;

        replace_private(&path, encoded)
    }

    fn unchanged(&self, file: &SessionFile) -> Option<&Entry> {
        self.files.get(&file.path).filter(|entry| {
            (entry.size, entry.modified, entry.inode) == (file.size, file.modified, file.inode)
                && entry.end.matches_index(file)
        })
    }

    pub fn last_read(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file).map(|entry| &entry.end)
    }

    pub fn current(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| entry.parser == PARSER_VERSION && (file.active || !entry.unchecked))
            .map(|entry| &entry.end)
    }

    pub fn sent(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| entry.parser == PARSER_VERSION)?
            .sent
            .as_deref()
    }

    pub fn described(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| entry.parser == PARSER_VERSION)?
            .described
            .as_deref()
    }

    pub fn describe(&mut self, file: &SessionFile, checkpoint: Checkpoint) {
        if let Some(entry) = self.files.get_mut(&file.path) {
            entry.described = Some(Box::new(checkpoint));
        }
    }

    pub fn finish_describing(&mut self, file: &SessionFile, end: Checkpoint) {
        if let Some(entry) = self.files.get_mut(&file.path) {
            entry.end.activity = end.activity;
            entry.described = None;
        }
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

    pub fn acknowledge(
        &mut self,
        file: &SessionFile,
        position: &HistoryPosition,
        checkpoint: Option<Checkpoint>,
    ) {
        if let Some(entry) = self.files.get_mut(&file.path) {
            if entry.end.position == *position {
                entry.sent = None;
            } else if let Some(checkpoint) = checkpoint {
                entry.sent = Some(Box::new(checkpoint));
            }
        }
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

    pub fn grown_from(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.files
            .get(&file.path)
            .filter(|entry| {
                entry.parser == PARSER_VERSION
                    && entry.inode == file.inode
                    && entry.size < file.size
                    && file.active
            })
            .map(|entry| &entry.end)
    }

    pub fn insert(&mut self, file: &SessionFile, scan: Scan) {
        let earlier = self
            .files
            .remove(&file.path)
            .filter(|entry| entry.parser == PARSER_VERSION);
        let (sent, described) = match earlier {
            Some(entry) if scan.continued => {
                let end = Box::new(entry.end);

                (
                    entry.sent.or(Some(end.clone())),
                    entry.described.or(Some(end)),
                )
            }
            Some(entry) if entry.end.position == scan.end.position => (entry.sent, entry.described),
            _ => (None, None),
        };

        self.files.insert(
            file.path.clone(),
            Entry {
                parser: PARSER_VERSION,
                size: file.size,
                modified: file.modified,
                inode: file.inode,
                end: scan.end,
                sent,
                described,
                unchecked: scan.continued,
            },
        );
    }

    pub fn forget(&mut self, file: &SessionFile) {
        self.files.remove(&file.path);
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
