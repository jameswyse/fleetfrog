mod activity;
mod antigravity;
mod antigravity_results;
mod antigravity_tasks;
mod claude;
mod codex;
mod content;
mod deepseek;
#[cfg(test)]
mod event_examples;
pub mod folder_places;
mod grok;
mod grok_calls;
mod kimi;
mod long_rows;
mod missing;
mod opencode;
mod opencode_database;
mod origin;
mod pace;
mod pi;
pub mod private_sessions;
mod protobuf;
mod record;
pub mod sources;
mod sqlite;
mod titles;
mod transcript;
mod upload;
mod worked_folders;
mod zcode;
mod zcode_database;

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use tokio::sync::{Mutex, OwnedMutexGuard, mpsc, watch};
use tokio::time::Instant;

use crate::config::AgentConfig;
use crate::disk_use::tool_name;
use crate::hub::rpc::HubClient;
use crate::log;
use crate::policy::load_policy;
use crate::private_folders::{self, PrivateFolders};
use crate::protocol::{
    ActivityPosition, AgentRequest, AwaitedSessions, CollectionCounts, HISTORY_VERSION,
    HistoryActivity, HistoryActivityReply, HistoryBatch, HistoryOrigin, HistoryPieces,
    HistoryPosition, HistoryPositions, HistoryReply, HistoryTool, SessionTitle, Tier,
};
use crate::scanner::Scanner;
use activity::upload::ActivityUpload;
use missing::{Found, Missing};
use origin::{Repositories, read_origin};
use pace::Pace;
use private_sessions::{PrivateSessions, are_still_shared, screen};
use record::{Record, Scan};
use sources::{Listing, SessionFile, SessionKey};
use titles::CodexNames;
use transcript::{Checkpoint, read};
use upload::{BatchLimit, Ended, LARGEST_BATCH, LARGEST_PLAIN_BATCH, Upload};

const TURN: Duration = Duration::from_secs(15);
const POLL_WHILE_UNWATCHED: Duration = Duration::from_secs(60);
const SHORTEST_POLL_WHILE_WATCHED: Duration = Duration::from_secs(5);
const LONGEST_POLL_WHILE_WATCHED: Duration = Duration::from_secs(15);
const POLL_PER_PASS_TIME: u32 = 10;
const REPORT_INTERVAL: Duration = Duration::from_secs(10);
const SAVE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const REPLY_TIMEOUT: Duration = Duration::from_secs(45);
const FIRST_RETRY_DELAY: Duration = Duration::from_secs(1);
const REREADING_PER_PASS: Duration = Duration::from_secs(3);
const REFUSAL_RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);
const MAXIMUM_RETRY_DELAY: Duration = Duration::from_secs(60);
const POSITIONS_PER_REQUEST: usize = 256;
const TITLES_PER_REQUEST: usize = 256;
const LOOKING_UP_PER_PASS: Duration = Duration::from_secs(3);

enum Interruption {
    Unavailable,
    Denied,
    Held,
    TurnedOff,
    FileChanged,
    TurnOver,
}

#[derive(PartialEq, Eq)]
enum Pass {
    CaughtUp,
    Unfinished,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Standing {
    Settled,
    DueForRereading,
    Unsent,
}

enum HeldActivity {
    Unsupported,
    Refused,
    At(ActivityPosition),
}

struct Held {
    transcript: HistoryPosition,
    activity: HeldActivity,
}

struct Session {
    key: SessionKey,
    copies: Vec<SessionFile>,
}

impl Session {
    fn is_active(&self) -> bool {
        self.copies.iter().any(|copy| copy.active)
    }
}

pub struct Progress {
    record: Record,
    private: Option<PrivateSessions>,
    pace: Pace,
    unsaved: bool,
    saved_at: Option<Instant>,
}

impl Progress {
    pub async fn load(config: &AgentConfig) -> Arc<Mutex<Self>> {
        let config = config.clone();

        Arc::new(Mutex::new(Self {
            record: in_background(move || Record::load(&config)).await,
            private: None,
            pace: Pace::default(),
            unsaved: false,
            saved_at: None,
        }))
    }
}

fn poll_while_watched(pass: Duration) -> Duration {
    (pass * POLL_PER_PASS_TIME).clamp(SHORTEST_POLL_WHILE_WATCHED, LONGEST_POLL_WHILE_WATCHED)
}

fn group_copies(files: Vec<SessionFile>) -> Vec<Session> {
    let mut sessions: Vec<Session> = Vec::new();
    let mut indexes = HashMap::new();

    for file in files {
        match indexes.get(&file.key) {
            Some(&index) => {
                let session: &mut Session = &mut sessions[index];

                session.copies.push(file);
            }
            None => {
                indexes.insert(file.key.clone(), sessions.len());
                sessions.push(Session {
                    key: file.key.clone(),
                    copies: vec![file],
                });
            }
        }
    }

    sessions
}

pub fn permitted_tools(configured: &watch::Receiver<Vec<HistoryTool>>) -> Vec<HistoryTool> {
    if load_policy().is_ok_and(|policy| policy.allows(Tier::Sessions)) {
        configured.borrow().clone()
    } else {
        Vec::new()
    }
}

fn are_all_in(tools: &[HistoryTool], collected: &[HistoryTool]) -> bool {
    tools.iter().all(|tool| collected.contains(tool))
}

pub async fn in_background<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(work)
        .await
        .expect("background session work finishes")
}

pub struct Collector {
    client: Arc<HubClient>,
    configured: watch::Receiver<Vec<HistoryTool>>,
    dashboard_visible: watch::Receiver<bool>,
    saves_titles: watch::Receiver<bool>,
    missing_session_seconds: watch::Receiver<Option<u64>>,
    missing: Missing,
    repositories: Repositories,
    progress: OwnedMutexGuard<Progress>,
    positions: HashMap<SessionKey, Option<Held>>,
    titles: HashMap<SessionKey, Option<String>>,
    codex_names: CodexNames,
    refusals_cleared_at: Instant,
    denied: HashSet<HistoryTool>,
    private_folders: PrivateFolders,
    blocked: bool,
    unreadable: HashMap<String, (u64, i64, Option<sources::Change>)>,
    deferred: HashSet<SessionKey>,
    turns: HashMap<SessionKey, Instant>,
    turn_ends: Instant,
    retry_delay: Duration,
    reported: Vec<CollectionCounts>,
    reported_at: Option<Instant>,
    announced: bool,
    caught_up: bool,
}

impl Collector {
    pub async fn start(
        progress: Arc<Mutex<Progress>>,
        client: Arc<HubClient>,
        scanner: Arc<Scanner>,
        configured: watch::Receiver<Vec<HistoryTool>>,
        dashboard_visible: watch::Receiver<bool>,
        saves_titles: watch::Receiver<bool>,
        missing_session_seconds: watch::Receiver<Option<u64>>,
    ) {
        let collector = Self {
            client,
            configured,
            dashboard_visible,
            saves_titles,
            missing_session_seconds,
            missing: Missing::default(),
            repositories: Repositories::new(scanner),
            progress: progress.lock_owned().await,
            positions: HashMap::new(),
            titles: HashMap::new(),
            codex_names: CodexNames::default(),
            refusals_cleared_at: Instant::now(),
            denied: HashSet::new(),
            private_folders: PrivateFolders::default(),
            blocked: false,
            unreadable: HashMap::new(),
            deferred: HashSet::new(),
            turns: HashMap::new(),
            turn_ends: Instant::now(),
            retry_delay: FIRST_RETRY_DELAY,
            reported: Vec::new(),
            reported_at: None,
            announced: false,
            caught_up: false,
        };

        collector.run().await;
    }

    async fn run(mut self) {
        loop {
            if self.configured.has_changed().unwrap_or(false) {
                self.configured.borrow_and_update();
                self.positions.clear();
                self.titles.clear();
                self.missing = Missing::default();
            }
            if self.refusals_cleared_at.elapsed() >= REFUSAL_RETRY_INTERVAL {
                self.refusals_cleared_at = Instant::now();
                self.positions.retain(|_, held| {
                    held.as_ref()
                        .is_some_and(|held| !matches!(held.activity, HeldActivity::Refused))
                });
            }

            let begun = Instant::now();

            if self.collect_once().await == Pass::CaughtUp {
                self.repositories.forget();
                self.wait_for_next_pass(begun.elapsed()).await;
            }
        }
    }

    async fn wait_for_next_pass(&self, pass: Duration) {
        let ended = Instant::now();
        let mut configured = self.configured.clone();
        let mut dashboard_visible = self.dashboard_visible.clone();

        loop {
            let pause = if *dashboard_visible.borrow_and_update() {
                poll_while_watched(pass)
            } else {
                POLL_WHILE_UNWATCHED
            };

            tokio::select! {
                () = tokio::time::sleep_until(ended + pause) => return,
                Ok(()) = configured.changed() => return,
                Ok(()) = dashboard_visible.changed() => {}
            }
        }
    }

    async fn wait(&self, duration: Duration) {
        let mut configured = self.configured.clone();

        tokio::select! {
            () = tokio::time::sleep(duration) => {}
            Ok(()) = configured.changed() => {}
        }
    }

    async fn back_off(&mut self) {
        self.wait(self.retry_delay).await;
        self.retry_delay = (self.retry_delay * 2).min(MAXIMUM_RETRY_DELAY);
    }

    fn collected_tools(&self) -> Vec<HistoryTool> {
        permitted_tools(&self.configured)
            .into_iter()
            .filter(|tool| !self.denied.contains(tool))
            .collect()
    }

    async fn may_send(&mut self, about: &[HistoryTool]) -> bool {
        let tools = self.collected_tools();
        let stopping = self.client.stop_retries.clone();
        let private = &mut self.progress.private;

        are_still_shared(private, tools, &self.private_folders, stopping).await
            && private_folders::load().is_ok_and(|folders| folders == self.private_folders)
            && are_all_in(about, &self.collected_tools())
    }

    async fn check_batch(&mut self, file: &SessionFile) -> Result<(), Interruption> {
        if !self.may_send(&[file.key.tool]).await {
            return Err(Interruption::TurnedOff);
        }
        if self.has_moved(file).await {
            return Err(Interruption::FileChanged);
        }
        Ok(())
    }

    async fn without_private(&mut self, listing: Listing) -> Option<Vec<SessionFile>> {
        let folders = match private_folders::load() {
            Ok(folders) => folders,
            Err(error) => {
                self.block(&format!("Could not read {}", error.path), error.message);
                return None;
            }
        };
        let is_new_list = folders != self.private_folders;

        self.private_folders = folders;

        if self.private_folders.is_empty() {
            self.blocked = false;
            self.progress.private = None;
            return Some(listing.files);
        }

        let stopping = self.client.stop_retries.clone();
        let private = &mut self.progress.private;

        match screen(private, listing, &self.private_folders, stopping).await {
            Ok(screened) => {
                if is_new_list || self.blocked {
                    log::info(&format!(
                        "Sessions staying on this machine: {}",
                        screened.kept
                    ));
                }
                self.blocked = false;
                Some(screened.shared)
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => None,
            Err(error) => {
                self.block("Could not tell which folders sessions ran in", error);
                None
            }
        }
    }

    fn block(&mut self, problem: &str, cause: impl std::fmt::Display) {
        if !self.blocked {
            log::error(&format!("{problem}, so no sessions are sent"), cause);
        }
        self.blocked = true;
    }

    async fn request<T: DeserializeOwned>(&self, request: AgentRequest) -> Option<T> {
        let reply = tokio::time::timeout(REPLY_TIMEOUT, self.client.call(request))
            .await
            .ok()?
            .ok()?;

        serde_json::from_value(reply).ok()
    }

    async fn request_at_pace<T: DeserializeOwned>(&mut self, request: AgentRequest) -> Option<T> {
        let begun = Instant::now();

        self.progress.pace.sending();

        let (reply, sent) = tokio::time::timeout(REPLY_TIMEOUT, self.client.upload(&request))
            .await
            .ok()?
            .ok()?;

        self.progress.pace.answered(sent, begun.elapsed());
        serde_json::from_value(reply).ok()
    }

    fn batch_limit(&mut self) -> BatchLimit {
        let limit = if self.client.compresses() {
            LARGEST_BATCH
        } else {
            LARGEST_PLAIN_BATCH
        };

        BatchLimit {
            bytes: self.progress.pace.batch_bytes().min(limit.bytes),
            ..limit
        }
    }

    async fn collect_once(&mut self) -> Pass {
        self.denied.clear();

        let tools = self.collected_tools();

        if tools.is_empty() {
            return Pass::CaughtUp;
        }

        self.read_codex_names_before_screening(&tools).await;

        let listed = tools.clone();
        let listing = in_background(move || sources::list(&listed)).await;

        self.progress.record.keep_only(&listing.files);

        let found = self.find_missing(&listing);

        let Some(files) = self.without_private(listing).await else {
            return Pass::CaughtUp;
        };

        let mut sessions = group_copies(files);

        if !self.announced {
            self.announced = true;
            log::info(&format!(
                "Collecting sessions: {} found on this machine",
                sessions.len()
            ));
        }

        sessions.sort_by_key(|session| {
            let active = session.is_active();

            (
                self.deferred.contains(&session.key),
                !active,
                self.turns.get(&session.key).copied().filter(|_| active),
            )
        });

        let Ok(found_positions) = self.find_positions(&sessions).await else {
            self.back_off().await;
            return Pass::Unfinished;
        };

        self.turn_ends = Instant::now() + TURN;

        let mut rereading = Duration::ZERO;
        let mut retrying = false;

        for session in &sessions {
            self.deferred.remove(&session.key);

            let standing = self.standing(session);

            if standing == Standing::Settled
                || (standing == Standing::DueForRereading && rereading >= REREADING_PER_PASS)
            {
                continue;
            }
            if Instant::now() > self.turn_ends || self.configured.has_changed().unwrap_or(false) {
                return Pass::Unfinished;
            }

            let begun = Instant::now();
            let collected = self.collect(session).await;

            if standing == Standing::DueForRereading {
                rereading += begun.elapsed();
            }

            self.turns.remove(&session.key);

            let turn_over = matches!(collected, Err(Interruption::TurnOver));

            match collected {
                Ok(()) | Err(Interruption::FileChanged) => (),
                Err(Interruption::TurnOver) => {
                    self.turns.insert(session.key.clone(), begun);
                }
                Err(Interruption::Unavailable) => {
                    self.positions.remove(&session.key);
                    self.deferred.insert(session.key.clone());
                    retrying = true;
                    self.back_off().await;
                }
                Err(Interruption::Denied) => {
                    self.denied.insert(session.key.tool);
                }
                Err(Interruption::Held) => {
                    self.positions.insert(session.key.clone(), None);
                }
                Err(Interruption::TurnedOff) => return Pass::Unfinished,
            }

            if found_positions
                && self
                    .reported_at
                    .is_none_or(|at| at.elapsed() >= REPORT_INTERVAL)
            {
                self.report(&tools, &sessions).await;
                self.report_titles(&tools, &sessions).await;
            }
            self.save_when_due().await;

            if turn_over {
                return Pass::Unfinished;
            }
        }

        if !found_positions {
            return Pass::Unfinished;
        }

        self.report(&tools, &sessions).await;
        self.report_titles(&tools, &sessions).await;

        if let Some((wait, found)) = found {
            self.report_missing(&tools, wait, &found).await;
        }

        if !retrying && !self.caught_up && self.denied.is_empty() {
            self.caught_up = true;
            self.progress.saved_at = None;
            log::info(&format!(
                "Session collection is up to date: {} of {} sessions are on the hub",
                self.reported
                    .iter()
                    .map(|counts| counts.collected)
                    .sum::<u64>(),
                self.reported.iter().map(|counts| counts.found).sum::<u64>(),
            ));
        }
        self.save_when_due().await;

        let described = self.describe_sessions(&sessions, rereading).await;

        if retrying {
            Pass::Unfinished
        } else {
            described
        }
    }

    fn undescribed<'a>(
        &self,
        session: &'a Session,
    ) -> Option<(&'a SessionFile, &Checkpoint, &ActivityPosition)> {
        if self.denied.contains(&session.key.tool) || !self.is_collected(session) {
            return None;
        }

        let HeldActivity::At(held) = &self.positions.get(&session.key)?.as_ref()?.activity else {
            return None;
        };
        let (file, end) = self.longest(session)?;
        let reader = activity::version(file.key.tool, self.progress.record.event_version);
        let is_described = held.reader == reader
            && end
                .activity
                .as_ref()
                .is_some_and(|activity| activity.position == *held);

        (!is_described && held.reader <= reader && self.progress.record.current(file).is_some())
            .then_some((file, end, held))
    }

    async fn describe_sessions(&mut self, sessions: &[Session], mut rereading: Duration) -> Pass {
        for session in sessions {
            let Some((file, end, held)) = self.undescribed(session) else {
                continue;
            };

            if rereading >= REREADING_PER_PASS && !session.is_active() {
                break;
            }
            if Instant::now() > self.turn_ends || self.configured.has_changed().unwrap_or(false) {
                return Pass::Unfinished;
            }

            let (end, held) = (end.clone(), held.clone());
            let described = self.describe(file, end, held, &mut rereading).await;

            self.save_when_due().await;

            match described {
                Ok(()) | Err(Interruption::FileChanged) => (),
                Err(Interruption::Held) => {
                    if let Some(Some(held)) = self.positions.get_mut(&session.key) {
                        held.activity = HeldActivity::Refused;
                    }
                }
                Err(Interruption::Denied) => {
                    self.denied.insert(session.key.tool);
                }
                Err(Interruption::Unavailable) => {
                    self.positions.remove(&session.key);
                    self.deferred.insert(session.key.clone());
                    self.back_off().await;
                    return Pass::Unfinished;
                }
                Err(Interruption::TurnOver) if rereading >= REREADING_PER_PASS => break,
                Err(Interruption::TurnOver | Interruption::TurnedOff) => return Pass::Unfinished,
            }
        }

        Pass::CaughtUp
    }

    async fn describe(
        &mut self,
        file: &SessionFile,
        end: Checkpoint,
        held: ActivityPosition,
        rereading: &mut Duration,
    ) -> Result<(), Interruption> {
        let events = self.progress.record.event_version;
        let reader = activity::version(file.key.tool, events);
        let beginning = Checkpoint::start(file.key.tool, events);

        if held.reader == reader {
            let described = self
                .progress
                .record
                .described(file)
                .filter(|described| {
                    described.activity.as_ref().is_some_and(|activity| {
                        activity.position.reader == held.reader
                            && activity.position.rows <= held.rows
                    })
                })
                .cloned();

            for from in described.into_iter().chain([beginning.clone()]) {
                let upload = ActivityUpload {
                    file: file.clone(),
                    from,
                    resume: held.clone(),
                    end: end.clone(),
                };

                if self.send_activity(upload, rereading).await? == Ended::Complete {
                    return Ok(());
                }
            }
        }

        let upload = ActivityUpload {
            file: file.clone(),
            from: beginning,
            resume: activity::beginning(reader),
            end,
        };

        self.send_activity(upload, rereading).await.map(|_| ())
    }

    async fn send_activity(
        &mut self,
        upload: ActivityUpload,
        rereading: &mut Duration,
    ) -> Result<Ended, Interruption> {
        let file = upload.file.clone();
        let transcript = upload.end.position.clone();
        let resumed = upload.resume.clone();
        let stopping = self.client.stop_retries.clone();
        let (sizes, requested) = mpsc::channel(1);
        let (sender, mut batches) = mpsc::channel(1);
        let mut reading_since = Instant::now();
        let reading = tokio::task::spawn_blocking(move || {
            upload.read_batches(|| stopping.is_cancelled(), requested, sender)
        });

        loop {
            let _ = sizes.send(self.batch_limit().bytes).await;
            let batch = batches.recv().await;

            *rereading += reading_since.elapsed();

            let Some(batch) = batch else {
                break;
            };

            self.check_batch(&file).await?;
            if batch.from != resumed
                && (Instant::now() > self.turn_ends || *rereading >= REREADING_PER_PASS)
            {
                return Err(Interruption::TurnOver);
            }

            let request = AgentRequest::HistoryActivity(HistoryActivity {
                version: HISTORY_VERSION,
                tool: file.key.tool,
                recording: file.key.recording.clone(),
                transcript: transcript.clone(),
                from: batch.from,
                to: batch.to.clone(),
                rows: batch.rows,
            });

            match self.request_at_pace(request).await {
                Some(HistoryActivityReply::Position { position }) if position == batch.to => {
                    self.retry_delay = FIRST_RETRY_DELAY;
                    self.deferred.clear();

                    if let Some(Some(held)) = self.positions.get_mut(&file.key) {
                        held.activity = HeldActivity::At(position);
                    }
                }
                Some(HistoryActivityReply::Position { .. } | HistoryActivityReply::Held) => {
                    return Err(Interruption::Held);
                }
                Some(HistoryActivityReply::Denied) => return Err(Interruption::Denied),
                Some(HistoryActivityReply::Unavailable) | None => {
                    return Err(Interruption::Unavailable);
                }
            }

            if let Some(checkpoint) = batch.checkpoint {
                self.progress.record.describe(&file, checkpoint);
                self.progress.unsaved = true;
            }

            reading_since = Instant::now();
        }

        match reading.await {
            Ok(Ok((Ended::Complete, end))) => {
                self.progress.record.finish_describing(&file, end);
                self.progress.unsaved = true;
                Ok(Ended::Complete)
            }
            Ok(Ok((Ended::Changed, _))) => {
                self.progress.record.forget(&file);
                Err(Interruption::FileChanged)
            }
            Ok(Ok((ended, _))) => Ok(ended),
            _ => Err(Interruption::Held),
        }
    }

    fn next_unknown(&self, sessions: &[Session]) -> Option<(HistoryTool, Vec<SessionKey>)> {
        let mut unknown = sessions
            .iter()
            .map(|session| &session.key)
            .filter(|key| !self.positions.contains_key(key) && !self.denied.contains(&key.tool))
            .peekable();
        let tool = unknown.peek()?.tool;
        let keys = unknown
            .filter(|key| key.tool == tool)
            .take(POSITIONS_PER_REQUEST)
            .cloned()
            .collect();

        Some((tool, keys))
    }

    async fn find_positions(&mut self, sessions: &[Session]) -> Result<bool, Interruption> {
        let started = Instant::now();

        while let Some((tool, keys)) = self.next_unknown(sessions) {
            if started.elapsed() > LOOKING_UP_PER_PASS || !self.may_send(&[tool]).await {
                return Ok(false);
            }

            let request = AgentRequest::HistoryPositions {
                version: HISTORY_VERSION,
                tool,
                sessions: keys.iter().map(|key| key.recording.clone()).collect(),
            };

            match self.request(request).await {
                Some(HistoryPositions::Positions {
                    positions,
                    activity,
                    events,
                }) if positions.len() == keys.len() => {
                    self.progress.record.event_version = events;

                    let mut activity = activity.map(Vec::into_iter);
                    let held = positions.into_iter().map(|transcript| {
                        let activity = match &mut activity {
                            Some(positions) => positions
                                .next()
                                .flatten()
                                .map_or(HeldActivity::Refused, HeldActivity::At),
                            None => HeldActivity::Unsupported,
                        };

                        transcript.map(|transcript| Held {
                            transcript,
                            activity,
                        })
                    });

                    self.positions.extend(keys.into_iter().zip(held));
                }
                Some(HistoryPositions::Denied) => {
                    self.denied.insert(tool);
                }
                _ => return Err(Interruption::Unavailable),
            }
        }

        Ok(true)
    }

    fn is_unreadable(&self, file: &SessionFile) -> bool {
        self.unreadable.get(&file.path) == Some(&(file.size, file.modified, file.changed))
    }

    fn longest<'a>(&self, session: &'a Session) -> Option<(&'a SessionFile, &Checkpoint)> {
        session
            .copies
            .iter()
            .rev()
            .filter(|copy| !self.is_unreadable(copy))
            .filter_map(|copy| Some((copy, self.progress.record.last_read(copy)?)))
            .max_by_key(|(_, end)| end.events)
    }

    fn is_empty(&self, session: &Session) -> bool {
        session.copies.iter().all(|copy| {
            self.progress
                .record
                .last_read(copy)
                .is_some_and(|end| end.events == 0)
        })
    }

    fn is_collected(&self, session: &Session) -> bool {
        let Some(Some(held)) = self.positions.get(&session.key) else {
            return false;
        };

        self.longest(session)
            .is_some_and(|(_, end)| end.events > 0 && end.position == held.transcript)
    }

    fn standing(&self, session: &Session) -> Standing {
        if self.denied.contains(&session.key.tool)
            || matches!(self.positions.get(&session.key), None | Some(None))
        {
            return Standing::Settled;
        }

        let every_copy = |read: fn(&Record, &SessionFile) -> bool| {
            session
                .copies
                .iter()
                .all(|copy| self.is_unreadable(copy) || read(&self.progress.record, copy))
        };

        if !every_copy(|record, copy| record.last_read(copy).is_some())
            || self
                .longest(session)
                .is_some_and(|(_, end)| end.events > 0 && !self.is_collected(session))
        {
            Standing::Unsent
        } else if every_copy(|record, copy| !record.needs_scan(copy)) {
            Standing::Settled
        } else {
            Standing::DueForRereading
        }
    }

    async fn collect(&mut self, session: &Session) -> Result<(), Interruption> {
        for copy in &session.copies {
            if !self.is_unreadable(copy) && self.progress.record.needs_scan(copy) {
                self.scan(copy).await?;
            }
        }

        match self.longest(session) {
            Some((copy, end)) => self.upload(copy, end.clone()).await,
            None => Ok(()),
        }
    }

    async fn has_moved(&mut self, file: &SessionFile) -> bool {
        let Some(private) = &mut self.progress.private else {
            return false;
        };
        let visited = private.last_visit(file);
        let read = file.clone();
        let has_moved = in_background(move || {
            visited.is_none_or(|visited| visited.has_moved_since(&read).unwrap_or(true))
        })
        .await;

        if has_moved {
            private.visit_again(file);
        }

        has_moved
    }

    async fn scan(&mut self, file: &SessionFile) -> Result<(), Interruption> {
        let earlier = self.progress.record.earlier(file).cloned();
        let stopping = self.client.stop_retries.clone();
        let scanned = file.clone();
        let events = self.progress.record.event_version;
        let result = in_background(move || {
            let earlier = match earlier {
                Some(earlier) if earlier.precedes(&scanned)? => Some(earlier),
                _ => None,
            };
            let continued = earlier.is_some();
            let mut from = earlier.unwrap_or_else(|| Checkpoint::start(scanned.key.tool, events));
            from.activity = from.activity.filter(|progress| {
                progress.position.reader == activity::version(scanned.key.tool, events)
            });

            read(
                &scanned,
                &from,
                None,
                || stopping.is_cancelled(),
                |_| Ok(()),
            )
            .map(|end| Scan { end, continued })
        })
        .await;

        if self.has_moved(file).await {
            return Err(Interruption::FileChanged);
        }

        match result {
            Ok(scan) => {
                self.unreadable.remove(&file.path);
                self.progress.record.insert(file, scan);
                self.progress.unsaved = true;
            }
            Err(error) if error.kind() == io::ErrorKind::ResourceBusy => (),
            Err(_) => {
                self.unreadable
                    .insert(file.path.clone(), (file.size, file.modified, file.changed));
            }
        }

        Ok(())
    }

    async fn describe_origin(&mut self, file: &SessionFile) -> Result<HistoryOrigin, Interruption> {
        let read = file.clone();
        let mut origin = in_background(move || read_origin(&read))
            .await
            .map_err(|_| Interruption::FileChanged)?;

        if let Some(private) = &mut self.progress.private
            && !private.check_origin(file, &origin)
        {
            return Err(Interruption::FileChanged);
        }

        if origin.repository.is_none()
            && let Some(folder) = &origin.folder
            && load_policy().is_ok_and(|policy| policy.allows(Tier::Repositories))
        {
            origin.repository = self.repositories.identify(folder).await;
        }

        Ok(origin)
    }

    async fn upload(&mut self, file: &SessionFile, end: Checkpoint) -> Result<(), Interruption> {
        let Some(Some(held)) = self.positions.get(&file.key) else {
            return Ok(());
        };
        let position = held.transcript.clone();

        if end.events == 0 || end.position == position {
            return Ok(());
        }

        let beginning =
            Checkpoint::start(file.key.tool, self.progress.record.event_version).without_activity();
        let end = end.without_activity();

        if (1..end.position.pieces).contains(&position.pieces)
            && self.progress.record.can_resume(file, &position)
        {
            let sent = self
                .progress
                .record
                .sent(file)
                .filter(|sent| sent.position.pieces <= position.pieces)
                .cloned()
                .map(Checkpoint::without_activity);

            for from in sent.into_iter().chain([beginning.clone()]) {
                let upload = Upload {
                    file: file.clone(),
                    from,
                    resume: position.clone(),
                    end: end.clone(),
                };

                if self.send(upload, None).await? == Ended::Complete {
                    return Ok(());
                }
            }
        }

        if position.pieces > 0 && !self.progress.record.can_replace(file, &position) {
            return Err(Interruption::FileChanged);
        }

        let origin = self.describe_origin(file).await?;
        let upload = Upload {
            file: file.clone(),
            from: beginning,
            resume: HistoryPosition::default(),
            end,
        };

        self.send(upload, Some(origin)).await.map(|_| ())
    }

    async fn send(
        &mut self,
        upload: Upload,
        mut origin: Option<HistoryOrigin>,
    ) -> Result<Ended, Interruption> {
        let file = upload.file.clone();
        let target = upload.end.events;
        let stopping = self.client.stop_retries.clone();
        let (limits, requested) = mpsc::channel(1);
        let (sender, mut batches) = mpsc::channel(1);
        let reading = tokio::task::spawn_blocking(move || {
            upload.read_batches(|| stopping.is_cancelled(), requested, sender)
        });

        loop {
            let _ = limits.send(self.batch_limit()).await;
            let Some(batch) = batches.recv().await else {
                break;
            };

            self.check_batch(&file).await?;

            let pieces = HistoryPieces {
                version: HISTORY_VERSION,
                tool: file.key.tool,
                recording: file.key.recording.clone(),
                target,
                pieces: batch.pieces,
            };
            let request = match origin.take() {
                Some(origin) => HistoryBatch::Start {
                    batch: pieces,
                    origin,
                },
                None => HistoryBatch::Continue {
                    batch: pieces,
                    position: batch.start,
                },
            };
            let starting = matches!(request, HistoryBatch::Start { .. });
            let reply = self
                .request_at_pace(AgentRequest::HistoryBatch(request))
                .await;

            match reply {
                Some(HistoryReply::Position { position }) if position == batch.end => {
                    self.retry_delay = FIRST_RETRY_DELAY;
                    self.deferred.clear();
                    self.progress
                        .record
                        .acknowledge(&file, &position, batch.checkpoint);
                    self.progress.unsaved = true;

                    if let Some(Some(held)) = self.positions.get_mut(&file.key) {
                        held.transcript = position;

                        if starting && !matches!(held.activity, HeldActivity::Unsupported) {
                            held.activity = HeldActivity::At(ActivityPosition::default());
                        }
                    }
                }
                Some(HistoryReply::Position { .. } | HistoryReply::Held) => {
                    return Err(Interruption::Held);
                }
                Some(HistoryReply::Denied) => return Err(Interruption::Denied),
                Some(HistoryReply::Unavailable) | None => return Err(Interruption::Unavailable),
            }

            if Instant::now() > self.turn_ends {
                return Err(Interruption::TurnOver);
            }
        }

        match reading.await {
            Ok(Ok(Ended::Changed)) => {
                self.progress.record.forget(&file);
                Err(Interruption::FileChanged)
            }
            Ok(Ok(ended)) => Ok(ended),
            _ => Err(Interruption::FileChanged),
        }
    }

    async fn report(&mut self, tools: &[HistoryTool], sessions: &[Session]) {
        let counts: Vec<CollectionCounts> = tools
            .iter()
            .filter(|tool| !self.denied.contains(tool))
            .map(|&tool| {
                let found = sessions
                    .iter()
                    .filter(|session| session.key.tool == tool && !self.is_empty(session));

                CollectionCounts {
                    tool,
                    found: found.clone().count() as u64,
                    collected: found.filter(|session| self.is_collected(session)).count() as u64,
                }
            })
            .collect();

        self.reported_at = Some(Instant::now());

        let counted: Vec<HistoryTool> = counts.iter().map(|counts| counts.tool).collect();

        if counts.is_empty() || counts == self.reported || !self.may_send(&counted).await {
            return;
        }

        let request = AgentRequest::ReportSessions {
            counts: counts.clone(),
        };
        let answered = tokio::time::timeout(REPLY_TIMEOUT, self.client.call(request)).await;

        if matches!(answered, Ok(Ok(_))) {
            self.reported = counts;
        }
    }

    fn saved_title(&self, session: &Session) -> Option<Option<String>> {
        match session.key.tool {
            HistoryTool::Codex => self.codex_names.get(&session.key.recording.session),
            _ => self
                .longest(session)
                .and_then(|(_, end)| end.title.as_ref())
                .map(|title| title.text.clone()),
        }
    }

    async fn read_codex_names_before_screening(&mut self, tools: &[HistoryTool]) {
        if *self.saves_titles.borrow() && tools.contains(&HistoryTool::Codex) {
            let names = std::mem::take(&mut self.codex_names);

            self.codex_names = in_background(move || names.refreshed()).await;
        }
    }

    async fn report_titles(&mut self, tools: &[HistoryTool], sessions: &[Session]) {
        if !*self.saves_titles.borrow() {
            return;
        }

        for &tool in tools {
            let changed: Vec<(SessionKey, Option<String>)> = sessions
                .iter()
                .filter(|session| {
                    session.key.tool == tool && session.key.recording.subagent.is_none()
                })
                .filter_map(|session| Some((session, self.saved_title(session)?)))
                .filter(|(session, title)| {
                    self.titles.get(&session.key) != Some(title) && self.is_collected(session)
                })
                .map(|(session, title)| (session.key.clone(), title))
                .collect();

            for titles in changed.chunks(TITLES_PER_REQUEST) {
                if !self.may_send(&[tool]).await {
                    break;
                }

                let request = AgentRequest::ReportSessionTitles {
                    tool,
                    titles: titles
                        .iter()
                        .map(|(key, title)| SessionTitle {
                            session: key.recording.session.clone(),
                            title: title.clone(),
                        })
                        .collect(),
                };

                if self.request::<()>(request).await.is_none() {
                    return;
                }

                self.titles.extend(titles.iter().cloned());
            }
        }
    }

    fn find_missing(&mut self, listing: &Listing) -> Option<(Duration, Found)> {
        let wait = Duration::from_secs((*self.missing_session_seconds.borrow())?);

        if !self.missing.needs_listing(wait, Instant::now()) {
            return None;
        }

        let found = Found::in_listing(listing);

        self.missing.forget_found(&found);
        Some((wait, found))
    }

    async fn report_missing(&mut self, tools: &[HistoryTool], wait: Duration, found: &Found) {
        if !self.missing.is_time_to_ask(wait, Instant::now()) {
            return;
        }

        for &tool in tools {
            if self.denied.contains(&tool) || !self.may_send(&[tool]).await {
                continue;
            }

            if !found.searched_everywhere_for(tool) {
                if found.could_not_read_a_folder_of(tool) && self.missing.is_first_unread(tool) {
                    log::info(&format!(
                        "Can't tell which {} sessions were deleted, because one of their folders can't be read",
                        tool_name(tool)
                    ));
                }

                continue;
            }

            let gone = self.missing.gone(tool, wait, Instant::now());
            let closed = gone.len();
            let request = AgentRequest::ReportMissingSessions {
                tool,
                missing: gone,
            };
            let Some(AwaitedSessions { awaited }) = self.request(request).await else {
                return;
            };

            if closed > 0 {
                log::info(&format!(
                    "Sessions that ended short because their files are no longer on this machine: {closed}"
                ));
            }
            self.missing.watch(tool, awaited, found, Instant::now());
        }

        self.missing.asked(Instant::now());
    }

    async fn save_when_due(&mut self) {
        if !self.progress.unsaved
            || self
                .progress
                .saved_at
                .is_some_and(|at| at.elapsed() < SAVE_INTERVAL)
        {
            return;
        }

        let encoded = self.progress.record.encode();

        self.progress.saved_at = Some(Instant::now());

        match in_background(move || Record::save(&encoded)).await {
            Ok(()) => self.progress.unsaved = false,
            Err(error) => log::warning("Could not save which sessions were collected", error),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::poll_while_watched;

    #[test]
    fn a_pass_that_takes_longer_waits_longer_up_to_the_usual_interval() {
        for (pass, wait) in [(20, 5_000), (800, 8_000), (12_000, 15_000)] {
            assert_eq!(
                poll_while_watched(Duration::from_millis(pass)),
                Duration::from_millis(wait)
            );
        }
    }
}
