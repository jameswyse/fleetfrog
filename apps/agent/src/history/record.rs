use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::os::unix::fs::DirBuilderExt;

use serde::{Deserialize, Serialize};

use super::grok::Session;
use super::sources::SessionFile;
use super::transcript::{Checkpoint, EventForm, SkillCoverage};
use crate::config::AgentConfig;
use crate::files::replace_private;
use crate::protocol::{HistoryPosition, HistoryTool, Recording};
use crate::{instance, paths};

const PARSER_VERSION: u32 = 3;
const LAST_PARSER_OF_ORIGINAL_EVENTS: u32 = 2;
const SKILL_EVENTS: u32 = 3;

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
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    restore_skill_sizes: bool,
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
    #[serde(default)]
    last_events: BTreeMap<String, i64>,
    #[serde(default)]
    partial: bool,
}

impl GrokUpload {
    fn is_retained_by(&self, session: &Session) -> bool {
        let last_events = session.last_events();

        (!self.has_folder || session.folder.is_some())
            && self.runs.is_subset(&session.reported_runs())
            && self
                .last_events
                .iter()
                .all(|(run, last)| last_events.get(run).is_some_and(|event| event >= last))
    }
}

fn recording_key(recording: &Recording) -> String {
    format!(
        "{}:{}",
        recording.session,
        recording.subagent.as_deref().unwrap_or_default()
    )
}

fn skill_key(recording: &Recording) -> String {
    crate::sha256_hex(recording_key(recording).as_bytes())
}

#[derive(Serialize, Deserialize)]
pub struct Record {
    pairing: Pairing,
    files: HashMap<String, Entry>,
    #[serde(default)]
    grok_uploads: HashMap<String, GrokUpload>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    skill_coverages: HashMap<String, SkillCoverage>,
    #[serde(skip)]
    pub form: EventForm,
    #[serde(skip)]
    skill_sizes: bool,
    #[serde(skip)]
    pub unsaved_coverage: bool,
}

pub fn state_folder() -> String {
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

    paths::join(&base, &instance::named(name))
}

fn record_path() -> String {
    paths::join(&state_folder(), "collected-sessions.json")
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
                skill_coverages: HashMap::new(),
                form: EventForm::default(),
                skill_sizes: false,
                unsaved_coverage: false,
            })
    }

    pub fn read_by(&mut self, events: Option<u32>) {
        self.form = EventForm::read_by(events);
        self.skill_sizes = events >= Some(SKILL_EVENTS);
    }

    pub fn skill_coverage(&self, file: &SessionFile, held: u64) -> Option<SkillCoverage> {
        if !self.skill_sizes || file.key.tool != HistoryTool::ClaudeCode {
            return None;
        }

        if let Some(coverage) = self.skill_coverages.get(&skill_key(&file.key.recording)) {
            return Some(coverage.clone());
        }
        let entry = self.files.get(&file.path);
        Some(SkillCoverage {
            through: entry.map_or(0, |entry| entry.end.offset),
            held_pieces: if entry.is_none() { held } else { 0 },
            ..Default::default()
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

    fn is_read_as_now(&self, entry: &Entry) -> bool {
        if self.skill_sizes && entry.restore_skill_sizes {
            return false;
        }
        let is_settled =
            self.form == EventForm::Original && entry.parser == LAST_PARSER_OF_ORIGINAL_EVENTS;

        (entry.parser == PARSER_VERSION || is_settled) && entry.end.is_in(self.form)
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
            .filter(|entry| self.is_read_as_now(entry) && (file.active || !entry.unchecked))
            .map(|entry| &entry.end)
    }

    pub fn sent(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| self.is_read_as_now(entry))?
            .sent
            .as_deref()
    }

    pub fn described(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| self.is_read_as_now(entry))?
            .described
            .as_deref()
    }

    pub fn describe(&mut self, file: &SessionFile, checkpoint: Checkpoint) {
        let restore_skill_sizes = self.needs_skill_replay(file);
        if let Some(entry) = self.files.get_mut(&file.path) {
            entry.restore_skill_sizes = restore_skill_sizes;
            entry.described = Some(Box::new(checkpoint));
        }
    }

    pub fn finish_describing(&mut self, file: &SessionFile, end: Checkpoint) {
        let restore_skill_sizes = self.needs_skill_replay(file);
        if let Some(entry) = self.files.get_mut(&file.path) {
            entry.end.activity = end.activity;
            entry.restore_skill_sizes = restore_skill_sizes;
            entry.described = None;
        }
    }

    fn needs_skill_replay(&self, file: &SessionFile) -> bool {
        !self.skill_sizes
            && file.key.tool == HistoryTool::ClaudeCode
            && self
                .skill_coverages
                .get(&skill_key(&file.key.recording))
                .is_some_and(|coverage| !coverage.measured.is_empty())
    }

    fn grok_upload(&self, file: &SessionFile) -> Option<&GrokUpload> {
        self.grok_uploads.get(&recording_key(&file.key.recording))
    }

    pub fn can_resume(&self, file: &SessionFile, position: &HistoryPosition) -> bool {
        match (file.grok(), self.grok_upload(file)) {
            (Some(session), Some(upload)) => {
                !upload.partial && upload.position == *position || upload.is_retained_by(session)
            }
            _ => true,
        }
    }

    pub fn can_replace(&self, file: &SessionFile, position: &HistoryPosition) -> bool {
        let Some(session) = file.grok() else {
            return true;
        };
        match self.grok_upload(file) {
            Some(upload) => {
                upload.is_retained_by(session)
                    && (upload.position == *position || !session.incomplete)
            }
            None => !session.incomplete,
        }
    }

    pub fn acknowledge(
        &mut self,
        file: &SessionFile,
        position: &HistoryPosition,
        checkpoint: Option<Checkpoint>,
    ) {
        let entry = self.files.get_mut(&file.path);
        let partial = entry
            .as_ref()
            .is_none_or(|entry| entry.end.position != *position);

        if let Some(entry) = entry {
            if !partial {
                entry.sent = None;
            } else if let Some(checkpoint) = checkpoint {
                entry.sent = Some(Box::new(checkpoint));
            }
        }

        if let Some(session) = file.grok() {
            self.grok_uploads.insert(
                recording_key(&file.key.recording),
                GrokUpload {
                    position: position.clone(),
                    runs: session.reported_runs(),
                    has_folder: session.folder.is_some(),
                    last_events: session.last_events(),
                    partial,
                },
            );
        }
    }

    pub fn earlier(&self, file: &SessionFile) -> Option<&Checkpoint> {
        if self.skill_sizes
            && file.key.tool == HistoryTool::ClaudeCode
            && !self
                .skill_coverages
                .contains_key(&skill_key(&file.key.recording))
        {
            return None;
        }
        self.files
            .get(&file.path)
            .filter(|entry| {
                self.is_read_as_now(entry)
                    && entry.inode == file.inode
                    && (entry.size < file.size
                        || file.opencode().is_some() && entry.size == file.size)
            })
            .map(|entry| &entry.end)
    }

    pub fn insert(&mut self, file: &SessionFile, mut scan: Scan) {
        if file.key.tool == HistoryTool::ClaudeCode {
            let key = skill_key(&file.key.recording);
            if let Some(mut coverage) = scan.end.skill_coverage.take() {
                coverage.held_pieces = 0;
                let previous = self.skill_coverages.get(&key);
                self.unsaved_coverage |=
                    previous.is_none_or(|p| p.measured.len() != coverage.measured.len());
                self.skill_coverages.insert(key, coverage);
            } else if let Some(coverage) = self.skill_coverages.get_mut(&key)
                && scan.end.offset > coverage.through
            {
                coverage.through = scan.end.offset;
                self.unsaved_coverage = true;
            }
        }
        let earlier = self
            .files
            .remove(&file.path)
            .filter(|entry| self.is_read_as_now(entry));
        let (sent, described) = match earlier {
            Some(entry) if scan.continued => {
                let end = Box::new(entry.end);

                (
                    entry
                        .sent
                        .filter(|sent| sent.position != end.position)
                        .or(Some(end.clone())),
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
                restore_skill_sizes: self.needs_skill_replay(file),
                size: file.size,
                modified: file.modified,
                inode: file.inode,
                end: scan.end,
                sent,
                described,
                unchecked: file.active
                    && (scan.continued
                        || matches!(
                            file.key.tool,
                            HistoryTool::Opencode | HistoryTool::Antigravity | HistoryTool::Zcode
                        )),
            },
        );
    }

    pub fn forget(&mut self, file: &SessionFile) {
        self.files.remove(&file.path);
    }

    pub fn keep_only(&mut self, files: &[SessionFile]) {
        let present: std::collections::HashSet<&str> =
            files.iter().map(|file| file.path.as_str()).collect();

        self.files.retain(|path, entry| {
            if present.contains(path.as_str()) {
                return true;
            }
            if entry.end.is_claude()
                && let Some(recording) = super::sources::saved_claude_recording(path)
            {
                self.skill_coverages
                    .entry(skill_key(&recording))
                    .or_insert_with(|| SkillCoverage {
                        through: entry.end.offset,
                        ..Default::default()
                    });
            }
            false
        });

        let mut recordings = std::collections::HashSet::new();
        for file in files {
            if let Some(session) = file.grok() {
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
