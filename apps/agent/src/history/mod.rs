mod claude;
mod codex;
mod content;
mod deepseek;
#[cfg(test)]
mod event_examples;
mod grok;
mod long_rows;
mod origin;
mod pace;
mod record;
pub mod sources;
mod transcript;
mod upload;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use tokio::sync::{Mutex, OwnedMutexGuard, mpsc, watch};
use tokio::time::Instant;

use crate::config::{AgentConfig, load_policy};
use crate::hub::rpc::HubClient;
use crate::log;
use crate::protocol::{
    AgentRequest, CollectionCounts, HISTORY_VERSION, HistoryBatch, HistoryOrigin, HistoryPieces,
    HistoryPosition, HistoryPositions, HistoryReply, HistoryTool, Tier,
};
use crate::scanner::Scanner;
use origin::{Repositories, read_origin};
use pace::Pace;
use record::{Record, Scan};
use sources::{SessionFile, SessionKey};
use transcript::{Checkpoint, read};
use upload::{Ended, Upload};

const POLL_INTERVAL: Duration = Duration::from_secs(15);
const REPORT_INTERVAL: Duration = Duration::from_secs(10);
const SAVE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const REPLY_TIMEOUT: Duration = Duration::from_secs(45);
const FIRST_RETRY_DELAY: Duration = Duration::from_secs(1);
const REREADING_PER_PASS: Duration = Duration::from_secs(3);
const REFUSAL_RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);
const MAXIMUM_RETRY_DELAY: Duration = Duration::from_secs(60);
const POSITIONS_PER_REQUEST: usize = 256;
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
    pace: Pace,
    unsaved: bool,
    saved_at: Option<Instant>,
}

impl Progress {
    pub async fn load(config: &AgentConfig) -> Arc<Mutex<Self>> {
        let config = config.clone();

        Arc::new(Mutex::new(Self {
            record: in_background(move || Record::load(&config)).await,
            pace: Pace::default(),
            unsaved: false,
            saved_at: None,
        }))
    }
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

pub async fn in_background<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(work)
        .await
        .expect("background session work finishes")
}

pub struct Collector {
    client: Arc<HubClient>,
    configured: watch::Receiver<Vec<HistoryTool>>,
    repositories: Repositories,
    progress: OwnedMutexGuard<Progress>,
    positions: HashMap<SessionKey, Option<HistoryPosition>>,
    refusals_cleared_at: Instant,
    denied: HashSet<HistoryTool>,
    unreadable: HashMap<String, (u64, i64, i64)>,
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
    ) {
        let collector = Self {
            client,
            configured,
            repositories: Repositories::new(scanner),
            progress: progress.lock_owned().await,
            positions: HashMap::new(),
            refusals_cleared_at: Instant::now(),
            denied: HashSet::new(),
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
            }
            if self.refusals_cleared_at.elapsed() >= REFUSAL_RETRY_INTERVAL {
                self.refusals_cleared_at = Instant::now();
                self.positions.retain(|_, position| position.is_some());
            }

            if self.collect_once().await == Pass::CaughtUp {
                self.repositories.forget();
                self.wait(POLL_INTERVAL).await;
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

    async fn request<T: DeserializeOwned>(&self, request: AgentRequest) -> Option<T> {
        let reply = tokio::time::timeout(REPLY_TIMEOUT, self.client.call(request))
            .await
            .ok()?
            .ok()?;

        serde_json::from_value(reply).ok()
    }

    async fn collect_once(&mut self) -> Pass {
        self.denied.clear();

        let tools = self.collected_tools();

        if tools.is_empty() {
            return Pass::CaughtUp;
        }

        let listed = tools.clone();
        let files = in_background(move || sources::list(&listed)).await;

        self.progress.record.keep_only(&files);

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

        self.turn_ends = Instant::now() + POLL_INTERVAL;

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

        if retrying {
            return Pass::Unfinished;
        }

        if !self.caught_up && self.denied.is_empty() {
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

        Pass::CaughtUp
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
            if started.elapsed() > LOOKING_UP_PER_PASS {
                return Ok(false);
            }

            let request = AgentRequest::HistoryPositions {
                version: HISTORY_VERSION,
                tool,
                sessions: keys.iter().map(|key| key.recording.clone()).collect(),
            };

            match self.request(request).await {
                Some(HistoryPositions::Positions { positions })
                    if positions.len() == keys.len() =>
                {
                    self.positions.extend(keys.into_iter().zip(positions));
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
        let Some(Some(position)) = self.positions.get(&session.key) else {
            return false;
        };

        self.longest(session)
            .is_some_and(|(_, end)| end.events > 0 && end.position == *position)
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
        } else if every_copy(|record, copy| record.current(copy).is_some()) {
            Standing::Settled
        } else {
            Standing::DueForRereading
        }
    }

    async fn collect(&mut self, session: &Session) -> Result<(), Interruption> {
        for copy in &session.copies {
            if !self.is_unreadable(copy) && self.progress.record.current(copy).is_none() {
                self.scan(copy).await;
            }
        }

        match self.longest(session) {
            Some((copy, end)) => self.upload(copy, end.clone()).await,
            None => Ok(()),
        }
    }

    async fn scan(&mut self, file: &SessionFile) {
        let earlier = self.progress.record.grown_from(file).cloned();
        let stopping = self.client.stop_retries.clone();
        let scanned = file.clone();
        let result = in_background(move || {
            let earlier = earlier.filter(|earlier| earlier.precedes(&scanned));
            let continued = earlier.is_some();
            let from = earlier.unwrap_or_else(|| Checkpoint::start(scanned.key.tool));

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

        match result {
            Ok(scan) => {
                self.unreadable.remove(&file.path);
                self.progress.record.insert(file, scan);
                self.progress.unsaved = true;
            }
            Err(_) => {
                self.unreadable
                    .insert(file.path.clone(), (file.size, file.modified, file.changed));
            }
        }
    }

    async fn describe_origin(&mut self, file: &SessionFile) -> Result<HistoryOrigin, Interruption> {
        let read = file.clone();
        let mut origin = in_background(move || read_origin(&read))
            .await
            .map_err(|_| Interruption::FileChanged)?;

        if origin.repository.is_none()
            && let Some(folder) = &origin.folder
        {
            origin.repository = self.repositories.identify(folder).await;
        }

        Ok(origin)
    }

    async fn upload(&mut self, file: &SessionFile, end: Checkpoint) -> Result<(), Interruption> {
        let Some(Some(position)) = self.positions.get(&file.key).cloned() else {
            return Ok(());
        };

        if end.events == 0 || end.position == position {
            return Ok(());
        }

        let beginning = Checkpoint::start(file.key.tool);

        if (1..end.position.pieces).contains(&position.pieces) {
            let sent = self
                .progress
                .record
                .sent(file)
                .filter(|sent| sent.position.pieces <= position.pieces)
                .cloned();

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
        let (sizes, requested) = mpsc::channel(1);
        let (sender, mut batches) = mpsc::channel(1);
        let reading = tokio::task::spawn_blocking(move || {
            upload.read_batches(|| stopping.is_cancelled(), requested, sender)
        });

        loop {
            let _ = sizes.send(self.progress.pace.batch_bytes()).await;
            let Some(batch) = batches.recv().await else {
                break;
            };

            if !self.collected_tools().contains(&file.key.tool) {
                return Err(Interruption::TurnedOff);
            }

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
            let begun = Instant::now();

            self.progress.pace.sending();

            let reply = self.request(AgentRequest::HistoryBatch(request)).await;

            if reply.is_some() {
                self.progress.pace.answered(batch.bytes, begun.elapsed());
            }

            match reply {
                Some(HistoryReply::Position { position }) if position == batch.end => {
                    self.retry_delay = FIRST_RETRY_DELAY;
                    self.deferred.clear();
                    self.progress
                        .record
                        .acknowledge(&file, &position, batch.checkpoint);
                    self.progress.unsaved = true;
                    self.positions
                        .insert(file.key.clone(), Some(position.clone()));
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

        if counts.is_empty() || counts == self.reported {
            return;
        }

        self.reported_at = Some(Instant::now());

        let request = AgentRequest::ReportSessions {
            counts: counts.clone(),
        };
        let answered = tokio::time::timeout(REPLY_TIMEOUT, self.client.call(request)).await;

        if matches!(answered, Ok(Ok(_))) {
            self.reported = counts;
        }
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
