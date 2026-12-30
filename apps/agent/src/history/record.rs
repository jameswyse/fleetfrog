use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::os::unix::fs::DirBuilderExt;

use serde::{Deserialize, Serialize};

use super::grok::Session;
use super::sources::{Change, SessionFile};
use super::transcript::{Checkpoint, EventForm};
use crate::config::AgentConfig;
use crate::files::replace_private;
use crate::protocol::{HistoryPosition, HistoryTool, Recording};
use crate::{instance, paths};

const LAST_PARSER_OF_ORIGINAL_EVENTS: u32 = 2;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    #[serde(default)]
    parser: u32,
    size: u64,
    modified: i64,
    #[serde(default)]
    changed: Option<Change>,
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

#[derive(Serialize, Deserialize)]
pub struct Record {
    pairing: Pairing,
    files: HashMap<String, Entry>,
    #[serde(default)]
    grok_uploads: HashMap<String, GrokUpload>,
    #[serde(skip)]
    pub event_version: Option<u32>,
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
                event_version: None,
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
        let form = EventForm::read_by(self.event_version);
        let is_settled =
            form == EventForm::Original && entry.parser == LAST_PARSER_OF_ORIGINAL_EVENTS;

        (entry.parser == entry.end.parser_version() || is_settled) && entry.end.is_in(form)
    }

    fn unchanged(&self, file: &SessionFile) -> Option<&Entry> {
        self.files.get(&file.path).filter(|entry| {
            (entry.size, entry.modified, entry.inode) == (file.size, file.modified, file.inode)
                && entry
                    .changed
                    .is_none_or(|known| file.changed.is_some_and(|now| known.same_times(now)))
                && entry.end.matches_index(file)
        })
    }

    pub fn last_read(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file).map(|entry| &entry.end)
    }

    pub fn needs_scan(&self, file: &SessionFile) -> bool {
        file.unsettled() || self.current(file).is_none()
    }

    pub fn current(&self, file: &SessionFile) -> Option<&Checkpoint> {
        self.unchanged(file)
            .filter(|entry| {
                entry.changed == file.changed
                    && self.is_read_as_now(entry)
                    && (file.active || !entry.unchecked)
            })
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
        self.files
            .get(&file.path)
            .filter(|entry| {
                self.is_read_as_now(entry)
                    && entry.inode == file.inode
                    && file.same_companions(entry.changed)
                    && (entry.size < file.size
                        || file.active && self.unchanged(file).is_some()
                        || file.opencode().is_some() && entry.size == file.size)
            })
            .map(|entry| &entry.end)
    }

    pub fn insert(&mut self, file: &SessionFile, scan: Scan) {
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
            Some(entry) if entry.end.position == scan.end.position => {
                let described = entry
                    .described
                    .filter(|_| entry.end.activity == scan.end.activity);
                (entry.sent, described)
            }
            _ => (None, None),
        };

        self.files.insert(
            file.path.clone(),
            Entry {
                parser: scan.end.parser_version(),
                size: file.size,
                modified: file.modified,
                changed: file.changed,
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

        self.files.retain(|path, _| present.contains(path.as_str()));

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::sources::{Source, session_file};
    use crate::test_support::Sandbox;

    fn codex_log(path: &str) -> SessionFile {
        session_file(
            path.into(),
            HistoryTool::Codex,
            Recording {
                session: "session".into(),
                subagent: None,
            },
            Source::Log,
        )
        .unwrap()
    }

    fn empty_record() -> Record {
        serde_json::from_str(r#"{"pairing":{"hub":"hub","machine":"machine"},"files":{}}"#).unwrap()
    }

    #[test]
    fn opencode_can_still_check_undo_at_the_same_size_after_going_quiet() {
        let home = Sandbox::new();
        let mut file = crate::history::opencode_database::example(&home);
        let mut record = empty_record();
        record.insert(
            &file,
            Scan {
                end: Checkpoint::start(file.key.tool, None),
                continued: false,
            },
        );
        file.active = false;
        file.modified += 1;
        assert!(record.earlier(&file).is_some());
    }

    #[test]
    fn a_pause_after_an_append_checks_the_tail_and_reads_no_rows_until_quiet() {
        use crate::history::transcript::{Reading, read};
        use std::io::Write;

        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        let row = format!("{{\"text\":\"{}\"}}\n", "a".repeat(40_000));
        std::fs::write(&path, row.repeat(3)).unwrap();
        let mut record = empty_record();
        let mut check = |file: &SessionFile| {
            if !record.needs_scan(file) {
                return (false, 0);
            }
            let prior = record
                .earlier(file)
                .filter(|end| end.precedes(file).unwrap());
            let continued = prior.is_some();
            let from = prior
                .cloned()
                .unwrap_or_else(|| Checkpoint::start(file.key.tool, None));
            let mut rows = 0;
            let end = read(
                file,
                &from,
                None,
                || false,
                |item| {
                    if matches!(item, Reading::RowEnd(_)) {
                        rows += 1;
                    }
                    Ok(())
                },
            )
            .unwrap();
            record.insert(file, Scan { end, continued });
            (continued, rows)
        };
        assert_eq!(check(&codex_log(&path)), (false, 3));
        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(row.as_bytes())
            .unwrap();
        let mut file = codex_log(&path);
        file.changed = Some(Change::new(9_001_234_567, 10_000));
        assert_eq!(check(&file), (true, 1));
        assert_eq!(check(&file), (true, 0));
        file.changed = Some(Change::new(9_001_234_567, 13_000));
        assert_eq!(check(&file), (true, 0));
        assert_eq!(check(&file), (false, 0));
        file.active = false;
        assert_eq!(check(&file), (false, 4));
        assert_eq!(check(&file), (false, 0));
    }

    #[test]
    fn a_legacy_log_is_due_for_rereading_without_losing_its_position() {
        let home = Sandbox::new();
        let path = home.path("session.jsonl");
        std::fs::write(&path, "{}\n").unwrap();
        let mut file = codex_log(&path);
        file.changed = Some(Change::new(9_001_234_567, 10_000));
        let mut record = empty_record();

        record.insert(
            &file,
            Scan {
                end: Checkpoint::start(file.key.tool, None),
                continued: false,
            },
        );
        assert!(record.current(&file).is_some());
        assert!(record.needs_scan(&file));
        let mut settled = file.clone();
        settled.changed = Some(Change::new(9_001_234_567, 13_000));
        assert!(record.last_read(&settled).is_some());
        assert!(record.needs_scan(&settled));
        let mut rewritten = settled.clone();
        rewritten.changed = Some(Change::new(9_001_234_568, 13_000));
        assert!(record.earlier(&rewritten).is_none());
        let mut saved = serde_json::to_value(&record).unwrap();
        saved["files"][&file.path]
            .as_object_mut()
            .unwrap()
            .remove("changed");
        let older: Record = serde_json::from_value(saved).unwrap();
        assert!(older.last_read(&file).is_some());
        assert!(older.current(&file).is_none());
        assert!(older.earlier(&file).is_some());
        file.active = false;
        assert!(older.earlier(&file).is_none());
        assert!(older.needs_scan(&file));
    }
}
