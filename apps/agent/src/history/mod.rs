mod activity;
mod claude;
mod codex;
mod content;
mod deepseek;
#[cfg(test)]
mod event_examples;
mod grok;
mod origin;
mod record;
pub mod sources;
mod transcript;
mod upload;

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use tokio::sync::{mpsc, watch};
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
use record::Record;
use sources::{SessionFile, SessionKey};
use transcript::{Checkpoint, read};
use upload::Upload;

const POLL_INTERVAL: Duration = Duration::from_secs(15);
const REPORT_INTERVAL: Duration = Duration::from_secs(10);
const SAVE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const REPLY_TIMEOUT: Duration = Duration::from_secs(45);
const FIRST_RETRY_DELAY: Duration = Duration::from_secs(1);
const REREADING_PER_PASS: Duration = Duration::from_secs(3);
const REFUSAL_RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);
const MAXIMUM_RETRY_DELAY: Duration = Duration::from_secs(60);
const POSITIONS_PER_REQUEST: usize = 256;

enum Interruption {
    Unavailable,
    Denied,
    Held,
    TurnedOff,
    FileChanged,
}

#[derive(PartialEq, Eq)]
enum Pass {
    CaughtUp,
    Unfinished,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Standing {
    Settled,
    ReadByEarlierVersion,
    Unsent,
}

struct Scan {
    from: Checkpoint,
    end: Checkpoint,
    continues: bool,
}

struct Session {
    key: SessionKey,
    copies: Vec<SessionFile>,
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
    record: Record,
    unsaved: bool,
    saved_at: Option<Instant>,
    positions: HashMap<SessionKey, Option<HistoryPosition>>,
    refusals_cleared_at: Instant,
    denied: HashSet<HistoryTool>,
    unreadable: HashMap<String, (u64, i64)>,
    deferred: HashSet<SessionKey>,
    retry_delay: Duration,
    reported: Vec<CollectionCounts>,
    reported_at: Option<Instant>,
    announced: bool,
    caught_up: bool,
}

impl Collector {
    pub async fn start(
        config: AgentConfig,
        client: Arc<HubClient>,
        scanner: Arc<Scanner>,
        configured: watch::Receiver<Vec<HistoryTool>>,
    ) {
        let record = in_background(move || Record::load(&config)).await;
        let collector = Self {
            client,
            configured,
            repositories: Repositories::new(scanner),
            record,
            unsaved: false,
            saved_at: None,
            positions: HashMap::new(),
            refusals_cleared_at: Instant::now(),
            denied: HashSet::new(),
            unreadable: HashMap::new(),
            deferred: HashSet::new(),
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

        self.record.keep_only(&files);

        let mut sessions = group_copies(files);

        if !self.announced {
            self.announced = true;
            log::info(&format!(
                "Collecting sessions: {} found on this machine",
                sessions.len()
            ));
        }

        if self.find_positions(&tools, &sessions).await.is_err() {
            self.back_off().await;
            return Pass::Unfinished;
        }

        let started = Instant::now();
        let mut rereading = Duration::ZERO;

        sessions.sort_by_key(|session| self.deferred.contains(&session.key));

        for session in &sessions {
            self.deferred.remove(&session.key);

            let standing = self.standing(session);

            if standing == Standing::Settled
                || (standing == Standing::ReadByEarlierVersion && rereading >= REREADING_PER_PASS)
            {
                continue;
            }
            if started.elapsed() > POLL_INTERVAL || self.configured.has_changed().unwrap_or(false) {
                return Pass::Unfinished;
            }

            let begun = Instant::now();
            let collected = self.collect(session).await;

            if standing == Standing::ReadByEarlierVersion {
                rereading += begun.elapsed();
            }

            match collected {
                Ok(()) | Err(Interruption::FileChanged) => (),
                Err(Interruption::Unavailable) => {
                    self.positions.remove(&session.key);
                    self.deferred.insert(session.key.clone());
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

            if self
                .reported_at
                .is_none_or(|at| at.elapsed() >= REPORT_INTERVAL)
            {
                self.report(&tools, &sessions).await;
            }
            self.save_when_due().await;
        }

        self.report(&tools, &sessions).await;

        if sessions
            .iter()
            .any(|session| self.deferred.contains(&session.key))
        {
            return Pass::Unfinished;
        }

        if !self.caught_up && self.denied.is_empty() {
            self.caught_up = true;
            self.saved_at = None;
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

    async fn find_positions(
        &mut self,
        tools: &[HistoryTool],
        sessions: &[Session],
    ) -> Result<(), Interruption> {
        for &tool in tools {
            let unknown: Vec<SessionKey> = sessions
                .iter()
                .map(|session| &session.key)
                .filter(|key| key.tool == tool && !self.positions.contains_key(key))
                .cloned()
                .collect();

            for keys in unknown.chunks(POSITIONS_PER_REQUEST) {
                let request = AgentRequest::HistoryPositions {
                    version: HISTORY_VERSION,
                    tool,
                    sessions: keys.iter().map(|key| key.recording.clone()).collect(),
                };

                match self.request(request).await {
                    Some(HistoryPositions::Positions { positions, .. })
                        if positions.len() == keys.len() =>
                    {
                        self.positions.extend(keys.iter().cloned().zip(positions));
                    }
                    Some(HistoryPositions::Denied) => {
                        self.denied.insert(tool);
                        break;
                    }
                    _ => return Err(Interruption::Unavailable),
                }
            }
        }

        Ok(())
    }

    fn is_unreadable(&self, file: &SessionFile) -> bool {
        self.unreadable.get(&file.path) == Some(&(file.size, file.modified))
    }

    fn longest<'a>(&self, session: &'a Session) -> Option<(&'a SessionFile, &Checkpoint)> {
        session
            .copies
            .iter()
            .rev()
            .filter(|copy| !self.is_unreadable(copy))
            .filter_map(|copy| Some((copy, self.record.last_read(copy)?)))
            .max_by_key(|(_, end)| end.events)
    }

    fn is_empty(&self, session: &Session) -> bool {
        session.copies.iter().all(|copy| {
            self.record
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
                .all(|copy| self.is_unreadable(copy) || read(&self.record, copy))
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
            Standing::ReadByEarlierVersion
        }
    }

    async fn collect(&mut self, session: &Session) -> Result<(), Interruption> {
        let Some(Some(position)) = self.positions.get(&session.key).cloned() else {
            return Ok(());
        };

        if let [only] = session.copies.as_slice() {
            let scan = self.scan(only, &position).await?;

            return self.upload(only, scan, position).await;
        }

        for copy in &session.copies {
            if !self.is_unreadable(copy) && self.record.current(copy).is_none() {
                match self.scan(copy, &position).await {
                    Ok(_) | Err(Interruption::FileChanged) => (),
                    Err(interruption) => return Err(interruption),
                }
            }
        }

        let Some(copy) = self.longest(session).map(|(copy, _)| copy) else {
            return Ok(());
        };
        let scan = self.scan(copy, &position).await?;

        self.upload(copy, scan, position).await
    }

    async fn scan(
        &mut self,
        file: &SessionFile,
        position: &HistoryPosition,
    ) -> Result<Scan, Interruption> {
        let beginning = Checkpoint::start(file.key.tool);

        if let Some(end) = self.record.current(file)
            && (position.pieces == 0 || end.position == *position)
        {
            return Ok(Scan {
                from: beginning,
                end: end.clone(),
                continues: end.position == *position,
            });
        }

        let earlier = self
            .record
            .earlier(file)
            .filter(|end| end.position.pieces <= position.pieces)
            .cloned();
        let stopping = self.client.stop_retries.clone();
        let (scanned, target) = (file.clone(), position.clone());
        let result = in_background(move || {
            let scan = |from: Checkpoint| -> io::Result<Scan> {
                let mut continues = target.pieces > 0 && from.position == target;
                let end = read(
                    &scanned,
                    &from,
                    None,
                    || stopping.is_cancelled(),
                    |piece| {
                        continues |= *piece.after == target;
                        Ok(())
                    },
                )?;

                Ok(Scan {
                    from,
                    end,
                    continues,
                })
            };

            if let Some(earlier) = earlier.filter(|earlier| earlier.precedes(&scanned)) {
                let found = scan(earlier)?;

                if found.continues {
                    return Ok(found);
                }
            }

            scan(beginning)
        })
        .await;

        self.unsaved = true;

        match result {
            Ok(scan) => {
                self.unreadable.remove(&file.path);
                self.record.insert(file, scan.end.clone());
                Ok(scan)
            }
            Err(_) => {
                self.unreadable
                    .insert(file.path.clone(), (file.size, file.modified));
                Err(Interruption::FileChanged)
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

    async fn upload(
        &mut self,
        file: &SessionFile,
        scan: Scan,
        position: HistoryPosition,
    ) -> Result<(), Interruption> {
        let Scan {
            from,
            end,
            continues,
        } = scan;

        if end.events == 0 || end.position == position {
            return Ok(());
        }

        if !continues && position.pieces > 0 && !self.record.can_replace(file, &position) {
            return Err(Interruption::FileChanged);
        }

        let mut origin = if continues {
            None
        } else {
            Some(self.describe_origin(file).await?)
        };
        let upload = Upload {
            file: file.clone(),
            from: if continues {
                from
            } else {
                Checkpoint::start(file.key.tool)
            },
            resume: if continues {
                position
            } else {
                HistoryPosition::default()
            },
            end: end.clone(),
        };
        let stopping = self.client.stop_retries.clone();
        let (sender, mut batches) = mpsc::channel(1);
        let reading = tokio::task::spawn_blocking(move || {
            upload.read_batches(|| stopping.is_cancelled(), sender)
        });

        while let Some(batch) = batches.recv().await {
            if !self.collected_tools().contains(&file.key.tool) {
                return Err(Interruption::TurnedOff);
            }

            let pieces = HistoryPieces {
                version: HISTORY_VERSION,
                tool: file.key.tool,
                recording: file.key.recording.clone(),
                target: end.events,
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

            match self.request(AgentRequest::HistoryBatch(request)).await {
                Some(HistoryReply::Position { position }) if position == batch.end => {
                    self.retry_delay = FIRST_RETRY_DELAY;
                    self.record.acknowledge(file, &position);
                    self.unsaved = true;
                    self.positions.insert(file.key.clone(), Some(position));
                }
                Some(HistoryReply::Position { .. } | HistoryReply::Held) => {
                    return Err(Interruption::Held);
                }
                Some(HistoryReply::Denied) => return Err(Interruption::Denied),
                Some(HistoryReply::Unavailable) | None => return Err(Interruption::Unavailable),
            }
        }

        match reading.await {
            Ok(Ok(())) => Ok(()),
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
        if !self.unsaved || self.saved_at.is_some_and(|at| at.elapsed() < SAVE_INTERVAL) {
            return;
        }

        let encoded = self.record.encode();

        self.saved_at = Some(Instant::now());

        match in_background(move || Record::save(&encoded)).await {
            Ok(()) => self.unsaved = false,
            Err(error) => log::warning("Could not save which sessions were collected", error),
        }
    }
}
