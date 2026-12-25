//! Discovers and reads this machine's checkouts, and turns each pass into a report for the hub.
//! Passes never overlap.

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use futures_util::future::try_join_all;
use futures_util::stream;
use tokio::sync::{OnceCell, watch};

use crate::actions::archive::Folders;
use crate::discovery::{
    UnknownCheckout, ask_checkout, by_repository, discover_checkouts, find_unknown_checkouts,
    name_main_checkouts, repository_checkouts, root_path,
};
use crate::git::fingerprint::{Fingerprint, fingerprint_repository};
use crate::git::{self, CheckoutLocation, RepositoryRefs};
use crate::github::{self, GithubReader, github_repository, pause_while_in_use};
use crate::hub::rpc::HubClient;
use crate::process::look_behind_apple_git_launcher;
use crate::protocol::{
    AgentRequest, AgentSchedule, Checkout, CheckoutStatus, FolderStatus, Placement, ReportedRoot,
    RepositoryIdentity, ScanReport,
};
use crate::scan_pace::{Finished, child_processor_time};
use crate::silent_drives::{
    NOT_ANSWERING, PLACES_ASKED_AT_ONCE, Silent, answered, ask, ask_in_steps, drive_failed,
    is_silent,
};
use crate::store;
use crate::time::Utc;

const READ_CONCURRENCY: usize = 4;
const RECENTLY_CHANGED: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Refs {
    ReadAgain,
    ReuseUnchanged,
}

struct KnownRefs {
    fingerprint: Fingerprint,
    refs: Arc<OnceCell<RepositoryRefs>>,
}

#[derive(Default)]
struct Present {
    checkouts: Vec<CheckoutLocation>,
    removed_paths: Vec<String>,
}

async fn find_present(locations: &[CheckoutLocation]) -> Present {
    let answered: Vec<Result<Present, Silent>> = stream::iter(by_repository(locations))
        .map(|(common_directory, checkouts)| async move {
            ask_in_steps(&common_directory, move |steps| {
                let mut found = Present::default();

                for location in checkouts {
                    steps.advance();

                    match std::fs::metadata(&location.path) {
                        Ok(_) => found.checkouts.push(location),
                        Err(error) if drive_failed(&error) => {}
                        Err(_) => found.removed_paths.push(location.path),
                    }
                }

                found
            })
            .await
        })
        .buffered(PLACES_ASKED_AT_ONCE)
        .collect()
        .await;
    let mut found = Present::default();

    for repository in answered.into_iter().flatten() {
        found.checkouts.extend(repository.checkouts);
        found.removed_paths.extend(repository.removed_paths);
    }

    found
}

struct Followed {
    in_use: Vec<CheckoutLocation>,
    quiet: Vec<CheckoutLocation>,
    removed_paths: Vec<String>,
}

struct Sent {
    content: String,
    changed_at: Option<Instant>,
}

#[derive(Default)]
struct State {
    /// Numbers requests and pass starts in the order they happen, so no two compare as equal.
    sequence: u64,
    /// The number discovery last started at.
    started_discovery: u64,
    locations: Vec<CheckoutLocation>,
    /// Each checkout's content as last reported, by path.
    sent: HashMap<String, Sent>,
    refs_by_common_directory: HashMap<String, KnownRefs>,
    read_in_use: Option<Finished>,
    read_quiet: Option<Finished>,
    searched: Option<Finished>,
    unusable_checkouts: HashSet<UnknownCheckout>,
}

impl State {
    fn follow(&mut self, found: &[CheckoutLocation]) {
        for location in found {
            match self
                .locations
                .iter_mut()
                .find(|known| known.path == location.path)
            {
                Some(known) => *known = location.clone(),
                None => self.locations.push(location.clone()),
            }
        }

        name_main_checkouts(&mut self.locations);
    }

    fn is_quiet(&self, location: &CheckoutLocation) -> bool {
        self.sent.get(&location.path).is_some_and(|sent| {
            sent.changed_at
                .is_none_or(|changed_at| changed_at.elapsed() > RECENTLY_CHANGED)
        })
    }
}

pub struct Scanner {
    client: Arc<HubClient>,
    github: Option<GithubReader>,
    trash_directory: String,
    /// The repository folders and Archive folder the hub last configured.
    folders: Arc<Mutex<Folders>>,
    /// Held for the length of each pass, and by the actions' rescans.
    pass: tokio::sync::Mutex<()>,
    state: Mutex<State>,
    /// True once the first discovery walk has found the checkouts, so they can be located.
    first_walk: watch::Sender<bool>,
}

/// A checkout's content with its timestamps blanked, so unchanged checkouts are not resent.
fn content_key(checkout: &Checkout) -> String {
    let mut blank = checkout.clone();

    blank.scanned_at = Utc::EPOCH;

    if let Some(github) = &mut blank.github {
        github.checked_at = Utc::EPOCH;
    }

    serde_json::to_string(&blank).expect("checkouts encode as JSON")
}

/// What is at each discovery folder and the Archive folder, so the dashboard can point out a
/// mistyped or missing one.
async fn inspect_roots(roots: &[String]) -> Result<Vec<ReportedRoot>, Silent> {
    try_join_all(roots.iter().cloned().map(|path| async move {
        let folder = root_path(&path);
        let status = ask(&folder.clone(), move || match std::fs::metadata(folder) {
            Ok(found) if found.is_dir() => FolderStatus::Folder,
            Ok(_) => FolderStatus::NotFolder,
            Err(_) => FolderStatus::Missing,
        })
        .await?;

        Ok(ReportedRoot { path, status })
    }))
    .await
}

impl Scanner {
    pub fn new(
        client: Arc<HubClient>,
        github_login: Option<String>,
        trash_directory: String,
        folders: Arc<Mutex<Folders>>,
    ) -> Scanner {
        Scanner {
            client,
            github: github_login.map(GithubReader::new),
            trash_directory,
            folders,
            pass: tokio::sync::Mutex::new(()),
            state: Mutex::new(State::default()),
            first_walk: watch::channel(false).0,
        }
    }

    async fn report(&self, report: ScanReport) -> Result<(), String> {
        self.client
            .call(AgentRequest::Report { report })
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub async fn report_trash(&self) -> Result<(), String> {
        let trash = self.trash_directory.clone();
        // A listing that failed isn't an empty trash, which would clear what the hub holds.
        let items = tokio::task::spawn_blocking(move || store::list_trash(&trash))
            .await
            .map_err(|error| format!("Couldn't list the trash: {error}"))??;

        self.report(ScanReport::Trash { items }).await
    }

    async fn read_checkout(
        &self,
        location: &CheckoutLocation,
        repository: &OnceCell<RepositoryRefs>,
        github_maximum_age: Duration,
    ) -> Checkout {
        let git = git::read_worktree_status(location, repository).await;
        // Archived checkouts don't need GitHub's view, which costs a request per repository.
        let github = match (&self.github, &git, repository.get()) {
            (Some(reader), Ok(status), Some(refs))
                if location.placement == Placement::Repositories =>
            {
                let branches = github::local_branch_names(status);

                reader
                    .read(location, &branches, refs, github_maximum_age)
                    .await
            }
            _ => None,
        };

        Checkout {
            path: location.path.clone(),
            identity: location.identity.clone(),
            origin_url: location.origin_url.clone(),
            directory_name: location.directory_name.clone(),
            worktree: location.worktree.clone(),
            placement: location.placement.clone(),
            status: match git {
                Ok(status) => CheckoutStatus::Read {
                    git: Box::new(status),
                },
                Err(error) => CheckoutStatus::Failed {
                    message: error.message,
                },
            },
            github,
            scanned_at: Utc::now(),
        }
    }

    async fn repositories_of(
        &self,
        targets: &[CheckoutLocation],
        refs: Refs,
    ) -> HashMap<String, Arc<OnceCell<RepositoryRefs>>> {
        let directories: HashSet<String> = targets
            .iter()
            .map(|location| location.common_directory.clone())
            .collect();
        let fingerprints: Vec<(String, Option<Fingerprint>)> = stream::iter(directories)
            .map(|directory| async move {
                let common_directory = directory.clone();
                let fingerprint = ask_in_steps(&directory, move |steps| {
                    answered(fingerprint_repository(&common_directory, steps))
                })
                .await
                .flatten();

                Some((directory, fingerprint.ok()?))
            })
            .buffer_unordered(PLACES_ASKED_AT_ONCE)
            .filter_map(std::future::ready)
            .collect()
            .await;
        let mut state = self.state.lock().unwrap();

        fingerprints
            .into_iter()
            .map(|(directory, fingerprint)| {
                let known = state.refs_by_common_directory.remove(&directory);
                let refs = match (known, &fingerprint) {
                    (Some(known), Some(now))
                        if refs == Refs::ReuseUnchanged
                            && known.fingerprint.proves_unchanged(now) =>
                    {
                        known.refs
                    }
                    _ => Arc::default(),
                };

                if let Some(fingerprint) = fingerprint {
                    let refs = refs.clone();

                    state
                        .refs_by_common_directory
                        .insert(directory.clone(), KnownRefs { fingerprint, refs });
                }

                (directory, refs)
            })
            .collect()
    }

    async fn read_all(
        &self,
        targets: &[CheckoutLocation],
        github_maximum_age: Duration,
        refs: Refs,
    ) -> Vec<Checkout> {
        let repositories = self.repositories_of(targets, refs).await;
        let targets: Vec<_> = targets
            .iter()
            .filter_map(|location| {
                let repository = repositories.get(&location.common_directory)?;

                Some((location.clone(), repository.clone()))
            })
            .collect();

        stream::iter(targets)
            .map(|(location, repository)| async move {
                let checkout = self
                    .read_checkout(&location, &repository, github_maximum_age)
                    .await;

                let unread = matches!(checkout.status, CheckoutStatus::Failed { .. })
                    && ask_checkout(&location.path).await.is_err();

                (!unread && !is_silent(&location.common_directory)).then_some(checkout)
            })
            .buffered(READ_CONCURRENCY)
            .filter_map(std::future::ready)
            .collect()
            .await
    }

    fn changed_since_sent(&self, checkouts: Vec<Checkout>) -> Vec<Checkout> {
        let state = self.state.lock().unwrap();

        checkouts
            .into_iter()
            .filter(|checkout| {
                let still_followed = state
                    .locations
                    .iter()
                    .any(|location| location.path == checkout.path);

                still_followed
                    && state
                        .sent
                        .get(&checkout.path)
                        .is_none_or(|sent| sent.content != content_key(checkout))
            })
            .collect()
    }

    /// Reports rereads that changed since they were last sent, and checkouts that went.
    async fn report_changed(
        &self,
        checkouts: Vec<Checkout>,
        removed_paths: Vec<String>,
    ) -> Result<(), String> {
        let changed = self.changed_since_sent(checkouts);

        if changed.is_empty() && removed_paths.is_empty() {
            return Ok(());
        }

        self.report_status(changed, removed_paths).await
    }

    fn forget_sent<'a>(&self, paths: impl Iterator<Item = &'a String>) {
        let mut state = self.state.lock().unwrap();

        for path in paths {
            state.sent.remove(path);
        }
    }

    async fn report_status(
        &self,
        changed: Vec<Checkout>,
        removed_paths: Vec<String>,
    ) -> Result<(), String> {
        let keys: Vec<(String, String)> = changed
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();

        self.forget_sent(keys.iter().map(|(path, _)| path).chain(&removed_paths));
        self.report(ScanReport::Status {
            changed,
            removed_paths: removed_paths.clone(),
            completed_at: Utc::now(),
        })
        .await?;

        // Only a delivered report retires checkouts that went, so a failed one leaves them for the
        // next status pass, which finds them gone.
        let mut state = self.state.lock().unwrap();

        state
            .locations
            .retain(|location| !removed_paths.contains(&location.path));

        for (path, content) in keys {
            let changed_at = Some(Instant::now());

            state.sent.insert(
                path,
                Sent {
                    content,
                    changed_at,
                },
            );
        }

        Ok(())
    }

    /// Takes the pass lock, unless a discovery started after the request, which has already covered
    /// it. A burst of requests collapses into one pass.
    async fn begin_discovery(&self) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        let requested = {
            let mut state = self.state.lock().unwrap();

            state.sequence += 1;
            state.sequence
        };
        let guard = self.pass.lock().await;
        let mut state = self.state.lock().unwrap();
        let State {
            sequence,
            started_discovery,
            ..
        } = &mut *state;

        if *started_discovery > requested {
            return None;
        }

        *sequence += 1;
        *started_discovery = *sequence;

        Some(guard)
    }

    /// Walks the roots and the Archive folder, reads every checkout found and replaces the hub's
    /// inventory.
    pub async fn discover(
        &self,
        roots: &[String],
        archive_folder: Option<&str>,
        github_maximum_age: Duration,
    ) -> Result<Vec<String>, String> {
        let Some(_pass) = self.begin_discovery().await else {
            return Ok(Vec::new());
        };

        look_behind_apple_git_launcher().await;

        let found = discover_checkouts(roots, archive_folder).await;

        // Actions can find the checkouts at once, while their status is still being read.
        {
            let mut state = self.state.lock().unwrap();

            if found.silent.is_empty() {
                state.locations = found.locations.clone();
            } else {
                state.follow(&found.locations);
            }
        }
        self.first_walk.send_replace(true);

        let before = child_processor_time();
        let checkouts = self
            .read_all(&found.locations, github_maximum_age, Refs::ReadAgain)
            .await;
        let finished = Finished::now(child_processor_time().saturating_sub(before));
        let read: HashSet<&str> = checkouts
            .iter()
            .map(|checkout| checkout.path.as_str())
            .collect();
        let silent: Vec<String> = found
            .locations
            .iter()
            .filter(|location| !read.contains(location.path.as_str()))
            .map(|location| location.common_directory.clone())
            .chain(found.silent)
            .collect();

        if !silent.is_empty() {
            self.report_changed(checkouts, Vec::new()).await?;
            return Ok(silent);
        }

        let mut reported_roots = roots.to_vec();

        reported_roots.extend(archive_folder.map(String::from));

        let contents: Vec<(String, String)> = checkouts
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();

        self.report(ScanReport::Discovery {
            checkouts,
            roots: inspect_roots(&reported_roots)
                .await
                .map_err(|Silent| NOT_ANSWERING)?,
            completed_at: Utc::now(),
        })
        .await?;
        self.record_discovery(contents, &found.locations, finished);
        self.report_trash().await?;
        Ok(Vec::new())
    }

    fn record_discovery(
        &self,
        contents: Vec<(String, String)>,
        locations: &[CheckoutLocation],
        finished: Finished,
    ) {
        let mut state = self.state.lock().unwrap();
        let mut previous = std::mem::take(&mut state.sent);

        state.sent = contents
            .into_iter()
            .map(|(path, content)| {
                let changed_at = previous.remove(&path).and_then(|sent| {
                    if sent.content == content {
                        sent.changed_at
                    } else {
                        Some(Instant::now())
                    }
                });

                (
                    path,
                    Sent {
                        content,
                        changed_at,
                    },
                )
            })
            .collect();
        state.refs_by_common_directory.retain(|directory, _| {
            locations
                .iter()
                .any(|location| location.common_directory == *directory)
        });
        state.read_quiet = Some(finished);
        state.unusable_checkouts.clear();
    }

    async fn find_arrived_repositories(&self) -> Vec<CheckoutLocation> {
        let known = self.state.lock().unwrap().locations.clone();
        let folders = self.folders.lock().unwrap().clone();
        let started = Instant::now();
        let folders = folders.resolve().await;
        let unknown = find_unknown_checkouts(&folders, &known).await;
        let cost = started.elapsed();
        let mut arrived: Vec<CheckoutLocation> = Vec::new();

        for checkout in unknown {
            if self
                .state
                .lock()
                .unwrap()
                .unusable_checkouts
                .contains(&checkout)
                || arrived
                    .iter()
                    .any(|location| location.path == checkout.directory)
            {
                continue;
            }

            let found = repository_checkouts(&checkout.directory, folders.archive.as_deref())
                .await
                .unwrap_or_default();

            if !found
                .iter()
                .any(|location| location.path == checkout.directory)
            {
                self.state
                    .lock()
                    .unwrap()
                    .unusable_checkouts
                    .insert(checkout);
            }

            arrived.extend(found);
        }

        let mut state = self.state.lock().unwrap();

        state.follow(&arrived);
        state.searched = Some(Finished::now(cost));
        state
            .locations
            .iter()
            .filter(|known| arrived.iter().any(|location| location.path == known.path))
            .cloned()
            .collect()
    }

    fn until_in_use_are_due(&self, interval: Duration) -> Duration {
        let read = self.state.lock().unwrap().read_in_use;

        read.map_or(Duration::ZERO, |finished| {
            finished.until_next_reading(interval)
        })
    }

    fn until_quiet_are_due(&self, interval: Duration) -> Duration {
        let read = self.state.lock().unwrap().read_quiet;

        read.map_or(Duration::ZERO, |finished| {
            finished.until_next_reading(interval)
        })
    }

    fn until_search_is_due(&self) -> Duration {
        let searched = self.state.lock().unwrap().searched;

        searched.map_or(Duration::ZERO, |finished| finished.until_next_search())
    }

    pub fn until_next_pass(&self, schedule: &AgentSchedule) -> Duration {
        let interval = Duration::from_secs(schedule.status_seconds);
        let until_quiet = self.until_quiet_are_due(interval);

        if schedule.dashboard_visible {
            until_quiet
                .min(self.until_in_use_are_due(interval))
                .min(self.until_search_is_due())
        } else {
            until_quiet
        }
    }

    async fn followed_checkouts(&self) -> Followed {
        let locations = self.state.lock().unwrap().locations.clone();
        let present = find_present(&locations).await;
        let state = self.state.lock().unwrap();
        let (quiet, in_use) = present
            .checkouts
            .into_iter()
            .filter(|location| location.placement == Placement::Repositories)
            .partition(|location| state.is_quiet(location));

        Followed {
            in_use,
            quiet,
            removed_paths: present.removed_paths,
        }
    }

    async fn report_arrived(&self, github_maximum_age: Duration) -> Result<(), String> {
        let mut arrived = self.find_arrived_repositories().await;

        arrived.retain(|location| location.placement == Placement::Repositories);

        let checkouts = self
            .read_all(&arrived, github_maximum_age, Refs::ReuseUnchanged)
            .await;

        self.report_changed(checkouts, Vec::new()).await
    }

    async fn report_in_use(&self, github_maximum_age: Duration) -> Result<(), String> {
        let followed = self.followed_checkouts().await;
        let before = child_processor_time();
        let checkouts = self
            .read_all(&followed.in_use, github_maximum_age, Refs::ReuseUnchanged)
            .await;
        let finished = Finished::now(child_processor_time().saturating_sub(before));

        self.state.lock().unwrap().read_in_use = Some(finished);
        self.report_changed(checkouts, followed.removed_paths).await
    }

    async fn report_quiet(&self, schedule: &AgentSchedule) -> Result<(), String> {
        let Followed {
            in_use,
            mut quiet,
            removed_paths,
        } = self.followed_checkouts().await;

        if !schedule.dashboard_visible {
            quiet.extend(in_use);
        }

        let github_maximum_age = Duration::from_secs(schedule.github_seconds);
        let before = child_processor_time();
        let checkouts = self
            .read_all(&quiet, github_maximum_age, Refs::ReuseUnchanged)
            .await;
        let finished = Finished::now(child_processor_time().saturating_sub(before));

        self.state.lock().unwrap().read_quiet = Some(finished);
        self.report_status(self.changed_since_sent(checkouts), removed_paths)
            .await
    }

    async fn report_arrived_and_in_use(&self, schedule: &AgentSchedule) -> Result<(), String> {
        let interval = Duration::from_secs(schedule.status_seconds);
        let github_maximum_age = Duration::from_secs(schedule.github_seconds);

        if self.until_search_is_due().is_zero() {
            self.report_arrived(github_maximum_age).await?;
        }

        if self.until_in_use_are_due(interval).is_zero() {
            self.report_in_use(github_maximum_age).await?;
        }

        Ok(())
    }

    async fn keep_reporting_arrived_and_in_use(
        &self,
        schedule: &AgentSchedule,
    ) -> Result<Infallible, String> {
        let interval = Duration::from_secs(schedule.status_seconds);

        loop {
            self.report_arrived_and_in_use(schedule).await?;
            tokio::time::sleep(
                self.until_in_use_are_due(interval)
                    .min(self.until_search_is_due()),
            )
            .await;
        }
    }

    /// Rereads the known checkouts that are due and reports only those that changed or disappeared.
    /// Archived checkouts are only checked for, since nothing works on them.
    pub async fn status(&self, schedule: &AgentSchedule) -> Result<(), String> {
        let _pass = self.pass.lock().await;
        let interval = Duration::from_secs(schedule.status_seconds);

        if schedule.dashboard_visible {
            self.report_arrived_and_in_use(schedule).await?;
        }

        if !self.until_quiet_are_due(interval).is_zero() {
            return Ok(());
        }

        tokio::select! {
            reported = self.report_quiet(schedule) => reported,
            Err(error) = self.keep_reporting_arrived_and_in_use(schedule), if schedule.dashboard_visible => Err(error),
        }
    }

    fn github_repositories_in_use(&self) -> HashSet<RepositoryIdentity> {
        let state = self.state.lock().unwrap();

        state
            .locations
            .iter()
            .filter(|location| location.placement == Placement::Repositories)
            .filter(|location| github_repository(&location.identity).is_some())
            .filter(|location| !state.is_quiet(location))
            .map(|location| location.identity.clone())
            .collect()
    }

    pub async fn keep_github_current(&self, schedule: &AgentSchedule) {
        let Some(github) = self.github.as_ref().filter(|_| schedule.dashboard_visible) else {
            return;
        };
        let maximum_age = Duration::from_secs(schedule.github_seconds);

        loop {
            let in_use = self.github_repositories_in_use();
            let pause = pause_while_in_use(in_use.len());

            if pause < maximum_age {
                for repository in &in_use {
                    github.refresh(repository, pause, maximum_age).await;
                }
            }

            tokio::time::sleep(Duration::from_secs(schedule.status_seconds)).await;
        }
    }

    /// Waits until the first discovery walk has found the checkouts.
    pub async fn discovered(&self) {
        let mut receiver = self.first_walk.subscribe();
        let _ = receiver.wait_for(|found| *found).await;
    }

    pub fn repository_named(&self, name: &str) -> Option<RepositoryIdentity> {
        let state = self.state.lock().unwrap();
        let mut identities = state
            .locations
            .iter()
            .filter(|location| location.directory_name == name)
            .map(|location| &location.identity);
        let first = identities.next()?;

        identities
            .all(|identity| identity == first)
            .then(|| first.clone())
    }

    pub fn locations(&self) -> Vec<CheckoutLocation> {
        self.state.lock().unwrap().locations.clone()
    }

    /// The checkout at `path` from the last discovery walk, if any.
    pub fn locate(&self, path: &str) -> Option<CheckoutLocation> {
        self.state
            .lock()
            .unwrap()
            .locations
            .iter()
            .find(|location| location.path == path)
            .cloned()
    }

    pub fn worktree_repository(&self, path: &str, worktree: &str) -> Option<CheckoutLocation> {
        self.locate(path).or_else(|| {
            let linked = self.locate(worktree)?;
            match &linked.worktree {
                crate::protocol::Worktree::Linked { main_path } if main_path == path => {
                    Some(linked)
                }
                _ => None,
            }
        })
    }

    /// Rereads every worktree of one repository after an action changed it, asking GitHub again so
    /// its default branch compares against what was just fetched.
    pub async fn rescan_repository(&self, common_directory: &str) -> Result<(), String> {
        let _pass = self.pass.lock().await;
        let targets: Vec<CheckoutLocation> = self
            .state
            .lock()
            .unwrap()
            .locations
            .iter()
            .filter(|location| location.common_directory == common_directory)
            .cloned()
            .collect();
        let checkouts = self
            .read_all(&targets, Duration::ZERO, Refs::ReadAgain)
            .await;

        self.report_changed(checkouts, Vec::new()).await
    }

    /// Follows a repository whose checkouts moved, arrived or went, as archiving, trashing,
    /// restoring, deleting, cloning and removing a worktree do. Drops the checkouts of the
    /// repository whose Git directory was `left`, and reads the main checkout at `main` with its
    /// linked worktrees wherever they are now. Both go in one report, so the hub never holds the
    /// repository half moved.
    pub async fn follow_repository(
        &self,
        left: Option<&str>,
        main: Option<&str>,
    ) -> Result<(), String> {
        let _pass = self.pass.lock().await;
        let found = match main {
            None => Vec::new(),
            Some(main) => {
                let folders = self.folders.lock().unwrap().clone();

                repository_checkouts(main, folders.resolve().await.archive.as_deref()).await?
            }
        };
        let removed_paths: Vec<String> = {
            let mut state = self.state.lock().unwrap();
            let removed_paths = state
                .locations
                .iter()
                .filter(|known| Some(known.common_directory.as_str()) == left)
                .filter(|known| !found.iter().any(|location| location.path == known.path))
                .map(|known| known.path.clone())
                .collect();

            state.follow(&found);

            removed_paths
        };
        let checkouts = self.read_all(&found, Duration::ZERO, Refs::ReadAgain).await;

        self.report_changed(checkouts, removed_paths).await
    }
}
