//! Discovers and reads this machine's checkouts, and turns each pass into a report for the hub.
//! Passes never overlap.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use futures_util::stream;
use tokio::sync::{OnceCell, watch};

use crate::actions::archive::Folders;
use crate::discovery::{
    UnknownCheckout, discover_checkouts, find_unknown_checkouts, repository_checkouts, root_path,
};
use crate::git::fingerprint::{Fingerprint, fingerprint_repository};
use crate::git::{self, CheckoutLocation, RepositoryRefs};
use crate::github::{self, GithubReader};
use crate::hub::rpc::HubClient;
use crate::process::look_behind_apple_git_launcher;
use crate::protocol::{
    AgentRequest, AgentSchedule, Checkout, CheckoutStatus, FolderStatus, Placement, ReportedRoot,
    RepositoryIdentity, ScanReport,
};
use crate::scan_pace::{Finished, child_processor_time, pause_before_next_pass};
use crate::store;
use crate::time::Utc;

const READ_CONCURRENCY: usize = 4;
const RECENTLY_CHANGED: Duration = Duration::from_secs(60 * 60);

type TimeUntilNextPass = Duration;

#[derive(Clone, Copy)]
pub enum PassKind {
    Discovery,
    Status,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Refs {
    ReadAgain,
    ReuseUnchanged,
}

struct KnownRefs {
    fingerprint: Fingerprint,
    refs: Arc<OnceCell<RepositoryRefs>>,
}

struct Sent {
    content: String,
    changed_at: Option<Instant>,
}

#[derive(Default)]
struct State {
    /// Numbers requests and pass starts in the order they happen, so no two compare as equal.
    sequence: u64,
    /// The number each kind of pass last started at.
    started_discovery: u64,
    started_status: u64,
    locations: Vec<CheckoutLocation>,
    /// Each checkout's content as last reported, by path.
    sent: HashMap<String, Sent>,
    refs_by_common_directory: HashMap<String, KnownRefs>,
    read_everything: Option<Finished>,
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
fn inspect_roots(roots: &[String]) -> Vec<ReportedRoot> {
    roots
        .iter()
        .map(|root| ReportedRoot {
            path: root.clone(),
            status: match std::fs::metadata(root_path(root)) {
                Ok(found) if found.is_dir() => FolderStatus::Folder,
                Ok(_) => FolderStatus::NotFolder,
                Err(_) => FolderStatus::Missing,
            },
        })
        .collect()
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
        let fingerprints = tokio::task::spawn_blocking(move || {
            directories
                .into_iter()
                .map(|directory| {
                    let fingerprint = fingerprint_repository(&directory);

                    (directory, fingerprint)
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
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
            .map(|location| {
                let repository = repositories
                    .get(&location.common_directory)
                    .cloned()
                    .unwrap_or_default();

                (location.clone(), repository)
            })
            .collect();

        stream::iter(targets)
            .map(|(location, repository)| async move {
                self.read_checkout(&location, &repository, github_maximum_age)
                    .await
            })
            .buffered(READ_CONCURRENCY)
            .collect()
            .await
    }

    fn changed_since_sent(&self, checkouts: Vec<Checkout>) -> Vec<Checkout> {
        let state = self.state.lock().unwrap();

        checkouts
            .into_iter()
            .filter(|checkout| {
                state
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

    async fn report_status(
        &self,
        changed: Vec<Checkout>,
        removed_paths: Vec<String>,
    ) -> Result<(), String> {
        let keys: Vec<(String, String)> = changed
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();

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

        for path in &removed_paths {
            state.sent.remove(path);
        }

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

    /// Takes the pass lock, unless a pass of this kind started after the request, which has
    /// already covered it. A burst of requests collapses into one pass.
    async fn begin(&self, kind: PassKind) -> Option<tokio::sync::MutexGuard<'_, ()>> {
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
            started_status,
            ..
        } = &mut *state;
        let started = match kind {
            PassKind::Discovery => started_discovery,
            PassKind::Status => started_status,
        };

        if *started > requested {
            return None;
        }

        *sequence += 1;
        *started = *sequence;

        Some(guard)
    }

    /// Walks the roots and the Archive folder, reads every checkout found and replaces the hub's
    /// inventory.
    pub async fn discover(
        &self,
        roots: &[String],
        archive_folder: Option<&str>,
        github_maximum_age: Duration,
    ) -> Result<(), String> {
        let Some(_pass) = self.begin(PassKind::Discovery).await else {
            return Ok(());
        };

        look_behind_apple_git_launcher().await;

        let found = discover_checkouts(roots, archive_folder).await;

        // Actions can find the checkouts at once, while their status is still being read.
        self.state.lock().unwrap().locations = found.locations.clone();
        self.first_walk.send_replace(true);
        found.complete?;

        let before = child_processor_time();
        let checkouts = self
            .read_all(&found.locations, github_maximum_age, Refs::ReadAgain)
            .await;
        let read_everything = Finished::now(child_processor_time().saturating_sub(before));
        let mut reported_roots = roots.to_vec();

        reported_roots.extend(archive_folder.map(String::from));

        let contents: Vec<(String, String)> = checkouts
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();

        self.report(ScanReport::Discovery {
            checkouts,
            roots: inspect_roots(&reported_roots),
            completed_at: Utc::now(),
        })
        .await?;
        self.record_discovery(contents, &found.locations, read_everything);
        self.report_trash().await
    }

    fn record_discovery(
        &self,
        contents: Vec<(String, String)>,
        locations: &[CheckoutLocation],
        read_everything: Finished,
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
        state.read_everything = Some(read_everything);
        state.unusable_checkouts.clear();
    }

    async fn find_arrived_repositories(&self) -> Vec<CheckoutLocation> {
        let known = {
            let state = self.state.lock().unwrap();

            if state
                .searched
                .is_some_and(|searched| !searched.until_next_search().is_zero())
            {
                return Vec::new();
            }

            state.locations.clone()
        };
        let folders = self.folders.lock().unwrap().clone();
        let Ok((unknown, archive, cost)) = tokio::task::spawn_blocking(move || {
            let started = Instant::now();
            let folders = folders.resolve();
            let unknown = find_unknown_checkouts(&folders, &known);

            (unknown, folders.archive, started.elapsed())
        })
        .await
        else {
            return Vec::new();
        };

        self.state.lock().unwrap().searched = Some(Finished::now(cost));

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

            let found = repository_checkouts(&checkout.directory, archive.as_deref())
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

        self.state.lock().unwrap().follow(&arrived);
        arrived
    }

    /// Rereads known checkouts and reports only those that changed or disappeared. Archived
    /// checkouts are only checked for, since nothing works on them.
    pub async fn status(&self, schedule: &AgentSchedule) -> Result<TimeUntilNextPass, String> {
        let interval = Duration::from_secs(schedule.status_seconds);
        let github_maximum_age = Duration::from_secs(schedule.github_seconds);
        let Some(_pass) = self.begin(PassKind::Status).await else {
            return Ok(interval);
        };
        let arrived: HashSet<String> = if schedule.dashboard_visible {
            self.find_arrived_repositories()
                .await
                .into_iter()
                .map(|location| location.path)
                .collect()
        } else {
            HashSet::new()
        };
        let (recent, quiet, removed_paths) = {
            let state = self.state.lock().unwrap();
            let (present, removed): (Vec<&CheckoutLocation>, Vec<&CheckoutLocation>) = state
                .locations
                .iter()
                .partition(|location| std::path::Path::new(&location.path).exists());
            let (quiet, recent): (Vec<CheckoutLocation>, Vec<CheckoutLocation>) = present
                .into_iter()
                .filter(|location| location.placement == Placement::Repositories)
                .cloned()
                .partition(|location| {
                    state.is_quiet(location) && !arrived.contains(&location.path)
                });
            let removed_paths: Vec<String> = removed
                .into_iter()
                .map(|location| location.path.clone())
                .collect();

            (recent, quiet, removed_paths)
        };
        let before = child_processor_time();
        let cost = || child_processor_time().saturating_sub(before);
        let checkouts = self
            .read_all(&recent, github_maximum_age, Refs::ReuseUnchanged)
            .await;
        let cost_of_recent = cost();

        self.report_changed(checkouts, removed_paths).await?;

        let resting = self
            .state
            .lock()
            .unwrap()
            .read_everything
            .filter(|finished| !finished.until_next_reading(interval).is_zero());
        let read_everything = match resting {
            Some(finished) => finished,
            None => {
                let checkouts = self
                    .read_all(&quiet, github_maximum_age, Refs::ReuseUnchanged)
                    .await;
                let finished = Finished::now(cost());

                self.state.lock().unwrap().read_everything = Some(finished);
                self.report_status(self.changed_since_sent(checkouts), Vec::new())
                    .await?;

                finished
            }
        };

        Ok(pause_before_next_pass(
            cost_of_recent,
            interval,
            &read_everything,
        ))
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

                repository_checkouts(main, folders.resolve().archive.as_deref()).await?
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
