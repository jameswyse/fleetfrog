//! Discovers and reads this machine's checkouts, and turns each pass into a report for the hub.
//! Passes never overlap.

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use futures_util::future::join_all;
use futures_util::stream;
use tokio::sync::{OnceCell, watch};

use crate::actions::archive::Folders;
use crate::checkout_disks::{Inventory, Mounts};
use crate::discovery::{
    Discovery, UnknownCheckout, ask_checkout, discover_checkouts, find_unknown_checkouts,
    locate_all, name_main_checkouts, repository_checkouts, root_path,
};
use crate::git::fingerprint::{Fingerprint, fingerprint_repository};
use crate::git::{self, CheckoutLocation, RepositoryRefs};
use crate::github::{self, GithubReader, GithubScan, github_repository, pause_while_in_use};
use crate::hub::rpc::HubClient;
use crate::paths;
use crate::policy::may_show_repositories;
use crate::process::look_behind_apple_git_launcher;
use crate::protocol::{
    AgentRequest, AgentSchedule, Checkout, CheckoutStatus, FolderStatus, GithubCli, Placement,
    ReportedRoot, RepositoryIdentity, ScanReport,
};
use crate::scan_pace::{Finished, measure_read};
use crate::silent_drives::{
    PLACES_ASKED_AT_ONCE, answered, ask, ask_in_steps, drive_failed, is_silent,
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
    unavailable: Vec<String>,
}

fn names_something(report: &ScanReport) -> bool {
    match report {
        ScanReport::Discovery {
            checkouts, roots, ..
        } => !checkouts.is_empty() || !roots.is_empty(),
        ScanReport::Status {
            changed,
            removed_paths,
            unavailable_paths,
            discovered_roots,
            ..
        } => {
            !changed.is_empty()
                || !removed_paths.is_empty()
                || !unavailable_paths.is_empty()
                || discovered_roots
                    .as_ref()
                    .is_some_and(|roots| !roots.is_empty())
        }
        ScanReport::Trash { .. } => true,
    }
}

async fn find_present(locations: &[CheckoutLocation]) -> Present {
    let mut found = Present::default();
    let mut reads = stream::iter(locations.to_vec())
        .map(|location| async move {
            let path = location.path.clone();
            let result = ask(&location.path, move || answered(std::fs::metadata(path)))
                .await
                .flatten();
            (location, result)
        })
        .buffered(PLACES_ASKED_AT_ONCE);
    while let Some((location, result)) = reads.next().await {
        match result {
            Ok(Some(_)) => found.checkouts.push(location),
            Ok(None) => found.removed_paths.push(location.path),
            Err(_) => found.unavailable.push(location.path),
        }
    }
    found
}

fn unread(targets: &[CheckoutLocation], checkouts: &[Checkout]) -> Vec<String> {
    let read: HashSet<_> = checkouts.iter().map(|checkout| &checkout.path).collect();
    targets
        .iter()
        .filter(|location| !read.contains(&location.path))
        .map(|location| location.path.clone())
        .collect()
}

struct Followed {
    in_use: Vec<CheckoutLocation>,
    quiet: Vec<CheckoutLocation>,
    removed_paths: Vec<String>,
    unavailable: Vec<String>,
}

struct Sent {
    content: Content,
    changed_at: Option<Instant>,
    reported_at: Instant,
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
    inventory: Inventory,
    mounts: Mounts,
    unavailable: HashSet<String>,
    blocked_folders: Vec<String>,
    retry_status: bool,
    retry_discovery: bool,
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
    github: OnceCell<Option<GithubReader>>,
    trash_directory: String,
    /// The repository folders and Archive folder the hub last configured.
    folders: Arc<Mutex<Folders>>,
    /// Held for the length of each pass, and by the actions' rescans.
    pass: tokio::sync::Mutex<()>,
    inventory_write: tokio::sync::Mutex<()>,
    archive_retry: tokio::sync::Mutex<()>,
    state: Mutex<State>,
    /// True once the first discovery walk has found the checkouts, so they can be located.
    first_walk: watch::Sender<bool>,
}

#[derive(PartialEq, Eq)]
struct Content {
    checkout: String,
    edited: Option<Utc>,
}

impl Sent {
    fn needs_update(&self, current: Content) -> bool {
        self.content.checkout != current.checkout
            || (self.content.edited != current.edited
                && self.reported_at.elapsed() >= Duration::from_secs(60))
    }
}

fn content_key(checkout: &Checkout) -> Content {
    let mut blank = checkout.clone();

    blank.scanned_at = Utc::EPOCH;

    if let Some(github) = &mut blank.github {
        github.checked_at = Utc::EPOCH;
    }

    let edited = match &mut blank.status {
        CheckoutStatus::Read { git } => git.last_edited_at.take(),
        CheckoutStatus::Failed { .. } => None,
    };
    Content {
        checkout: serde_json::to_string(&blank).expect("checkouts encode as JSON"),
        edited,
    }
}

/// What is at each discovery folder and the Archive folder, so the dashboard can point out a
/// mistyped or missing one.
async fn resolve_roots(roots: &[String]) -> Vec<(String, String, FolderStatus)> {
    join_all(roots.iter().cloned().map(|path| async move {
        let folder = root_path(&path);
        let answer = ask(&folder.clone(), move || {
            let status = match std::fs::metadata(&folder) {
                Ok(found) if found.is_dir() => FolderStatus::Folder,
                Ok(_) => FolderStatus::NotFolder,
                Err(error) if drive_failed(&error) => FolderStatus::Unavailable,
                Err(_) => FolderStatus::Missing,
            };
            (paths::resolve_existing(&folder).unwrap_or(folder), status)
        })
        .await
        .unwrap_or_else(|_| (root_path(&path), FolderStatus::Unavailable));
        (path, answer.0, answer.1)
    }))
    .await
}

fn inspect_roots(
    roots: Vec<(String, String, FolderStatus)>,
    inventory: &mut Inventory,
    mounts: &Mounts,
    silent: &mut Vec<String>,
) -> Vec<ReportedRoot> {
    let mut reported = Vec::new();
    for (path, resolved, status) in roots {
        let replacement = (status == FolderStatus::Folder).then_some(resolved.as_str());
        let status = if inventory.folder_unmounted(&path, replacement) {
            FolderStatus::Unavailable
        } else if status == FolderStatus::Unavailable
            || silent.contains(&root_path(&path))
            || silent.contains(&resolved)
        {
            silent.push(
                inventory
                    .resolved_folder(&path)
                    .cloned()
                    .unwrap_or(resolved),
            );
            FolderStatus::Unavailable
        } else {
            inventory.remember_folder(&path, &resolved, mounts);
            status
        };
        let resolved_path = inventory
            .resolved_folder(&path)
            .filter(|resolved| **resolved != root_path(&path))
            .cloned();
        reported.push(ReportedRoot {
            path,
            status,
            resolved_path,
        });
    }
    reported
}

async fn recheck_omissions(
    found: &mut Discovery,
    inventory: &Inventory,
    mounts: &Mounts,
    configured: &[String],
    archive_folder: Option<&str>,
) {
    let unavailable = inventory.unavailable(mounts, &found.silent);
    let seen: HashSet<_> = found
        .locations
        .iter()
        .map(|location| &location.path)
        .collect();
    let omitted = inventory
        .checkouts
        .keys()
        .filter(|path| !seen.contains(path) && unavailable.binary_search(path).is_err())
        .cloned()
        .collect::<Vec<_>>();
    let mut accessible = Vec::new();
    let mut probed = stream::iter(omitted)
        .map(|path| async move {
            let dot_git = paths::join(&path, ".git");
            let result = ask(&path, move || answered(std::fs::metadata(dot_git)))
                .await
                .flatten();
            (path, result)
        })
        .buffer_unordered(PLACES_ASKED_AT_ONCE);
    while let Some((path, result)) = probed.next().await {
        match result {
            Err(_) => found.silent.push(path),
            Ok(Some(_)) => accessible.push(path),
            Ok(None) => {}
        }
    }
    if accessible.is_empty() {
        return;
    }
    let mut sources: HashSet<_> = found
        .locations
        .iter()
        .map(|location| location.common_directory.as_str())
        .collect();
    for path in inventory.unavailable(mounts, &found.silent) {
        if configured
            .iter()
            .filter_map(|root| inventory.resolved_folder(root))
            .any(|folder| paths::is_within(&path, folder))
        {
            sources.insert(inventory.checkouts[&path].common());
        }
    }
    let mut candidates = Vec::new();
    let mut checked = stream::iter(accessible)
        .map(|path| {
            let common = inventory.checkouts[&path].common();
            let tracked = sources.contains(common);
            async move {
                match git::registered_worktrees(&path, common).await {
                    Err(error) if error.unavailable => Some(Err(path)),
                    _ if tracked => Some(Ok(path)),
                    _ => None,
                }
            }
        })
        .buffered(PLACES_ASKED_AT_ONCE)
        .filter_map(std::future::ready);
    while let Some(result) = checked.next().await {
        match result {
            Ok(path) => candidates.push(path),
            Err(path) => found.silent.push(path),
        }
    }
    drop(checked);
    if candidates.is_empty() {
        return;
    }
    let archive = archive_folder
        .and_then(|name| inventory.resolved_folder(name))
        .map(String::as_str);
    let recovered = locate_all(candidates, archive).await;
    found.silent.extend(recovered.silent);
    found
        .locations
        .extend(recovered.locations.into_iter().filter(|location| {
            inventory
                .checkouts
                .get(&location.path)
                .is_some_and(|saved| saved.common() == location.common_directory)
        }));
    name_main_checkouts(&mut found.locations);
}

fn github_reader(cli: &GithubCli) -> Option<GithubReader> {
    match cli {
        GithubCli::Available { login } => Some(GithubReader::new(login.clone())),
        GithubCli::Unavailable { .. } => None,
    }
}

impl Scanner {
    pub fn new(
        client: Arc<HubClient>,
        github_cli: Option<&GithubCli>,
        trash_directory: String,
        folders: Arc<Mutex<Folders>>,
    ) -> Scanner {
        Scanner {
            client,
            github: OnceCell::new_with(github_cli.map(github_reader)),
            trash_directory,
            folders,
            pass: tokio::sync::Mutex::new(()),
            inventory_write: tokio::sync::Mutex::new(()),
            archive_retry: tokio::sync::Mutex::new(()),
            state: Mutex::new(State::default()),
            first_walk: watch::channel(false).0,
        }
    }

    async fn report(&self, report: ScanReport) -> Result<(), String> {
        if names_something(&report) && !may_show_repositories() {
            return Err("This machine stopped showing its repos during the scan".into());
        }

        self.client
            .call(AgentRequest::Report { report })
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub async fn report_trash(&self) -> Result<(), String> {
        if !may_show_repositories() {
            return Ok(());
        }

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
        github: &GithubScan,
        github_maximum_age: Duration,
    ) -> Option<Checkout> {
        let git = git::read_worktree_status(location, repository).await;
        if git.as_ref().is_err_and(|error| error.unavailable) {
            return None;
        }
        // Archived checkouts don't need GitHub's view, which costs a request per repository.
        let github = match (self.github.get(), &git, repository.get()) {
            (Some(Some(reader)), Ok(status), Some(refs))
                if location.placement == Placement::Repositories =>
            {
                let branches = github::local_branch_names(status);

                reader
                    .read(github, location, &branches, refs, github_maximum_age)
                    .await
            }
            _ => None,
        };

        Some(Checkout {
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
        })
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

                let fingerprint = match fingerprint.ok()? {
                    Some(reading) => reading.finish().await,
                    None => None,
                };
                Some((directory, fingerprint))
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

        let github = &GithubScan::default();
        stream::iter(targets)
            .map(|(location, repository)| async move {
                let checkout = self
                    .read_checkout(&location, &repository, github, github_maximum_age)
                    .await?;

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
                        .is_none_or(|sent| sent.needs_update(content_key(checkout)))
            })
            .collect()
    }

    /// Reports rereads that changed since they were last sent, and checkouts that went.
    async fn report_changed(
        &self,
        checkouts: Vec<Checkout>,
        targets: &[CheckoutLocation],
        removed_paths: Vec<String>,
    ) -> Result<(), String> {
        let unavailable = unread(targets, &checkouts);
        let changed = self.changed_since_sent(checkouts);

        if changed.is_empty() && removed_paths.is_empty() && unavailable.is_empty() {
            return Ok(());
        }

        self.report_status(changed, removed_paths, unavailable)
            .await
    }

    fn forget_sent<'a>(&self, paths: impl Iterator<Item = &'a String>) {
        let mut state = self.state.lock().unwrap();

        for path in paths {
            state.sent.remove(path);
        }
    }

    async fn report_status(
        &self,
        mut changed: Vec<Checkout>,
        mut removed_paths: Vec<String>,
        mut unavailable_paths: Vec<String>,
    ) -> Result<(), String> {
        if changed.is_empty() && removed_paths.is_empty() && unavailable_paths.is_empty() {
            return self
                .report(ScanReport::Status {
                    changed,
                    removed_paths,
                    unavailable_paths,
                    discovered_roots: None,
                    completed_at: Utc::now(),
                })
                .await;
        }
        let mounts = Mounts::read().await?;
        let writing = self.inventory_write.lock().await;
        let (mut inventory, locations) = {
            let state = self.state.lock().unwrap();
            if state.inventory.changed(&state.mounts, &mounts) {
                return Ok(());
            }
            let locations = changed
                .iter()
                .filter_map(|checkout| {
                    state
                        .locations
                        .iter()
                        .find(|location| location.path == checkout.path)
                        .cloned()
                })
                .collect::<Vec<_>>();
            (state.inventory.clone(), locations)
        };
        #[cfg(target_os = "macos")]
        let mounts = {
            let before = self.state.lock().unwrap().mounts.clone();
            let mounts = inventory
                .identify(mounts, &locations, &[], Some((&before, &removed_paths)))
                .await;
            self.state.lock().unwrap().mounts = mounts.clone();
            mounts
        };
        inventory.check_mounts(&mounts);
        unavailable_paths.extend(inventory.unavailable(&mounts, &[]));
        unavailable_paths.sort();
        unavailable_paths.dedup();
        removed_paths.retain(|path| unavailable_paths.binary_search(path).is_err());
        changed.retain(|checkout| unavailable_paths.binary_search(&checkout.path).is_err());
        inventory.follow(
            locations
                .iter()
                .filter(|location| unavailable_paths.binary_search(&location.path).is_err()),
            &mounts,
        );
        self.save_inventory(inventory).await?;
        drop(writing);
        {
            let mut state = self.state.lock().unwrap();
            unavailable_paths.retain(|path| !state.unavailable.contains(path));
            for path in &unavailable_paths {
                state.sent.remove(path);
            }
        }
        let keys: Vec<(String, Content)> = changed
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();

        self.forget_sent(keys.iter().map(|(path, _)| path).chain(&removed_paths));
        self.report(ScanReport::Status {
            changed,
            removed_paths: removed_paths.clone(),
            unavailable_paths: unavailable_paths.clone(),
            discovered_roots: None,
            completed_at: Utc::now(),
        })
        .await?;

        if !removed_paths.is_empty() {
            let _writing = self.inventory_write.lock().await;
            let mut inventory = self.state.lock().unwrap().inventory.clone();
            for path in &removed_paths {
                inventory.remove(path);
            }
            self.save_inventory(inventory).await?;
        }

        // Only a delivered report retires checkouts that went, so a failed one leaves them for the
        // next status pass, which finds them gone.
        let mut state = self.state.lock().unwrap();

        state
            .locations
            .retain(|location| !removed_paths.contains(&location.path));

        state.retry_status |= !unavailable_paths.is_empty();
        state.unavailable.extend(unavailable_paths);
        for path in removed_paths {
            state.unavailable.remove(&path);
        }
        for (path, content) in keys {
            state.unavailable.remove(&path);
            let changed_at = Some(Instant::now());

            state.sent.insert(
                path,
                Sent {
                    content,
                    changed_at,
                    reported_at: Instant::now(),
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
    pub async fn discover(&self, github_maximum_age: Duration) -> Result<Vec<String>, String> {
        let Some(_pass) = self.begin_discovery().await else {
            return Ok(Vec::new());
        };

        self.scan_folders(github_maximum_age).await
    }

    async fn save_inventory(&self, inventory: Inventory) -> Result<(), String> {
        if self.state.lock().unwrap().inventory != inventory {
            inventory.save().await?;
            self.state.lock().unwrap().inventory = inventory;
        }
        Ok(())
    }

    async fn report_no_repositories(&self) -> Result<(), String> {
        let inventory = Inventory::load().await?;
        let mounts = Mounts::read().await?;
        {
            let mut state = self.state.lock().unwrap();
            state.inventory = inventory;
            state.mounts = mounts;
            state.locations.clear();
            state.unavailable.clear();
            state.blocked_folders.clear();
        }
        self.first_walk.send_replace(true);
        self.report(ScanReport::Discovery {
            checkouts: Vec::new(),
            roots: Vec::new(),
            completed_at: Utc::now(),
        })
        .await?;
        self.record_discovery(Vec::new(), &[], Finished::now(Duration::ZERO));
        self.report_trash().await
    }

    async fn scan_folders(&self, github_maximum_age: Duration) -> Result<Vec<String>, String> {
        let configured = self.folders.lock().unwrap().clone();
        {
            let mut state = self.state.lock().unwrap();
            state.sequence += 1;
            state.retry_discovery = true;
        }
        if configured.is_empty() {
            self.report_no_repositories().await?;
            return Ok(Vec::new());
        }
        let Folders {
            roots,
            archive_folder,
        } = configured;
        let archive_folder = archive_folder.as_deref();
        look_behind_apple_git_launcher().await;
        let mut inventory = Inventory::load().await?;
        let mounts = Mounts::read().await?;
        let mut found = discover_checkouts(&roots, archive_folder).await;
        found.silent.extend(
            found
                .denied
                .drain(..)
                .filter(|directory| inventory.knows_under(directory)),
        );
        let mut configured = roots.to_vec();
        configured.extend(archive_folder.map(String::from));
        let folders = resolve_roots(&configured).await;
        #[cfg(target_os = "macos")]
        let mounts = inventory
            .identify(mounts, &found.locations, &folders, None)
            .await;
        inventory.check_mounts(&mounts);
        found.locations.retain(|location| {
            !inventory.under_missing_mount(&location.path)
                && !inventory.under_missing_mount(&location.common_directory)
        });
        let previous = inventory.clone();
        let reported_roots = inspect_roots(folders, &mut inventory, &mounts, &mut found.silent);
        recheck_omissions(&mut found, &inventory, &mounts, &configured, archive_folder).await;
        {
            let mut state = self.state.lock().unwrap();
            state.inventory = previous;
            state.locations = found.locations.clone();
            state.mounts = mounts.clone();
            state.unavailable = inventory
                .unavailable(&mounts, &found.silent)
                .into_iter()
                .collect();
        }
        self.first_walk.send_replace(true);
        let (mut checkouts, finished) =
            measure_read(self.read_all(&found.locations, github_maximum_age, Refs::ReadAgain))
                .await;
        let away = inventory.unavailable(&mounts, &[]);
        checkouts.retain(|checkout| {
            matches!(checkout.status, CheckoutStatus::Read { .. })
                || away.binary_search(&checkout.path).is_err()
        });
        let read: HashSet<_> = checkouts.iter().map(|checkout| &checkout.path).collect();
        let successful: HashSet<_> = checkouts
            .iter()
            .filter(|checkout| matches!(checkout.status, CheckoutStatus::Read { .. }))
            .map(|checkout| checkout.path.as_str())
            .collect();
        let acknowledged = inventory.clone();
        inventory.follow(
            found
                .locations
                .iter()
                .filter(|location| read.contains(&location.path)),
            &mounts,
        );
        let silent: Vec<String> = found
            .locations
            .iter()
            .filter(|location| !read.contains(&location.path))
            .map(|location| location.path.clone())
            .chain(found.silent)
            .collect();
        if inventory.changed(&mounts, &Mounts::read().await?) {
            return Ok(vec!["mount table".into()]);
        }
        self.save_inventory(acknowledged.before_report(&inventory))
            .await?;
        let unavailable_paths: Vec<_> = inventory
            .unavailable(&mounts, &silent)
            .into_iter()
            .filter(|path| {
                !read.contains(path) && !inventory.replaced_at(path, &mounts, &successful)
            })
            .collect();
        let removed_paths: Vec<_> = inventory
            .checkouts
            .keys()
            .filter(|path| !read.contains(path) && unavailable_paths.binary_search(path).is_err())
            .cloned()
            .collect();
        let contents = checkouts
            .iter()
            .map(|checkout| (checkout.path.clone(), content_key(checkout)))
            .collect();
        let completed_at = Utc::now();
        let report = if unavailable_paths.is_empty()
            && silent.is_empty()
            && reported_roots
                .iter()
                .all(|root| root.status != FolderStatus::Unavailable)
        {
            ScanReport::Discovery {
                checkouts,
                roots: reported_roots,
                completed_at,
            }
        } else {
            ScanReport::Status {
                changed: checkouts,
                removed_paths: removed_paths.clone(),
                unavailable_paths: unavailable_paths.clone(),
                discovered_roots: Some(reported_roots),
                completed_at,
            }
        };
        self.report(report).await?;
        for path in removed_paths {
            inventory.remove(&path);
        }
        inventory.prune(&configured);
        self.save_inventory(inventory).await?;
        {
            let mut state = self.state.lock().unwrap();
            state.blocked_folders = silent.clone();
            state.unavailable = unavailable_paths.into_iter().collect();
        }
        self.record_discovery(contents, &found.locations, finished);
        if silent.is_empty() {
            self.report_trash().await?;
        }
        Ok(silent)
    }

    fn record_discovery(
        &self,
        contents: Vec<(String, Content)>,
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
                        reported_at: Instant::now(),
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
        state.retry_status = false;
        state.retry_discovery = false;
        state.unusable_checkouts.clear();
    }

    async fn find_arrived_repositories(&self) -> Result<Vec<CheckoutLocation>, String> {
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

        {
            let state = self.state.lock().unwrap();
            arrived.retain(|location| !state.inventory.under_missing_mount(&location.path));
        }
        let mut state = self.state.lock().unwrap();
        state.follow(&arrived);
        state.searched = Some(Finished::now(cost));
        Ok(state
            .locations
            .iter()
            .filter(|known| arrived.iter().any(|location| location.path == known.path))
            .cloned()
            .collect())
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
            unavailable: present.unavailable,
        }
    }

    async fn report_arrived(&self, github_maximum_age: Duration) -> Result<(), String> {
        let mut arrived = self.find_arrived_repositories().await?;

        arrived.retain(|location| location.placement == Placement::Repositories);

        let checkouts = self
            .read_all(&arrived, github_maximum_age, Refs::ReuseUnchanged)
            .await;

        self.report_changed(checkouts, &arrived, Vec::new()).await
    }

    async fn report_in_use(&self, github_maximum_age: Duration) -> Result<(), String> {
        let followed = self.followed_checkouts().await;
        let (checkouts, finished) =
            measure_read(self.read_all(&followed.in_use, github_maximum_age, Refs::ReuseUnchanged))
                .await;

        self.state.lock().unwrap().read_in_use = Some(finished);
        let mut unavailable = followed.unavailable;
        unavailable.extend(unread(&followed.in_use, &checkouts));
        let changed = self.changed_since_sent(checkouts);
        if changed.is_empty() && followed.removed_paths.is_empty() && unavailable.is_empty() {
            return Ok(());
        }
        self.report_status(changed, followed.removed_paths, unavailable)
            .await
    }

    async fn report_quiet(&self, schedule: &AgentSchedule) -> Result<(), String> {
        let Followed {
            in_use,
            mut quiet,
            removed_paths,
            mut unavailable,
        } = self.followed_checkouts().await;

        if !schedule.dashboard_visible {
            quiet.extend(in_use);
        }

        let github_maximum_age = Duration::from_secs(schedule.github_seconds);
        let (checkouts, finished) =
            measure_read(self.read_all(&quiet, github_maximum_age, Refs::ReuseUnchanged)).await;

        self.state.lock().unwrap().read_quiet = Some(finished);
        unavailable.extend(unread(&quiet, &checkouts));
        self.report_status(
            self.changed_since_sent(checkouts),
            removed_paths,
            unavailable,
        )
        .await
    }

    pub fn retry_archives(
        self: &Arc<Self>,
    ) -> Option<impl Future<Output = Result<(), String>> + use<>> {
        let state = self.state.lock().unwrap();
        if state.retry_discovery || state.unavailable.is_empty() {
            return None;
        }
        let archives: Vec<_> = state
            .locations
            .iter()
            .filter(|location| {
                location.placement != Placement::Repositories
                    && state.unavailable.contains(&location.path)
                    && !state.inventory.away(&location.path, &state.mounts)
            })
            .cloned()
            .collect();
        if archives.is_empty() {
            return None;
        }
        let discovery = state.sequence;
        let scanner = self.clone();
        Some(async move {
            let Ok(_retry) = scanner.archive_retry.try_lock() else {
                return Ok(());
            };
            let mut readings = stream::iter(archives)
                .map(|location| {
                    let scanner = &scanner;
                    async move {
                        let checkout = scanner
                            .read_checkout(
                                &location,
                                &OnceCell::new(),
                                &GithubScan::default(),
                                Duration::ZERO,
                            )
                            .await
                            .filter(|checkout| {
                                matches!(checkout.status, CheckoutStatus::Read { .. })
                            });
                        let found = locate_all([location.path.clone()], Some(&location.path)).await;
                        if !found.silent.is_empty() {
                            return None;
                        }
                        let unchanged = found.locations.iter().any(|current| {
                            current.path == location.path
                                && current.identity == location.identity
                                && current.origin_url == location.origin_url
                                && current.git_directory == location.git_directory
                                && current.common_directory == location.common_directory
                                && current.placement == location.placement
                        });
                        Some((location, checkout, unchanged))
                    }
                })
                .buffer_unordered(READ_CONCURRENCY);
            while let Some(reading) = readings.next().await {
                let Some((location, checkout, unchanged)) = reading else {
                    continue;
                };
                let _pass = scanner.pass.lock().await;
                {
                    let mut state = scanner.state.lock().unwrap();
                    if state.sequence != discovery {
                        break;
                    }
                    if !state.unavailable.contains(&location.path)
                        || !state.locations.contains(&location)
                    {
                        continue;
                    }
                    if !unchanged {
                        state.retry_discovery = true;
                        continue;
                    }
                }
                if let Some(checkout) = checkout {
                    scanner
                        .report_status(vec![checkout], Vec::new(), Vec::new())
                        .await?;
                }
            }
            Ok(())
        })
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

    async fn omitted_checkout_answered(&self) -> bool {
        let omitted: Vec<_> = {
            let state = self.state.lock().unwrap();
            state
                .unavailable
                .iter()
                .filter(|path| {
                    !state.inventory.away(path, &state.mounts)
                        && !state
                            .locations
                            .iter()
                            .any(|location| location.path == **path)
                })
                .filter_map(|path| {
                    let checkout = state.inventory.checkouts.get(path)?;
                    let folder = state
                        .blocked_folders
                        .iter()
                        .find(|folder| paths::is_within(path, folder))
                        .unwrap_or(path);
                    Some((path.clone(), folder.clone(), checkout.common().to_owned()))
                })
                .collect()
        };
        stream::iter(omitted)
            .map(|(path, folder, common)| async move {
                let probe = folder.clone();
                ask(&folder, move || {
                    answered(std::fs::read_dir(probe)).map(drop)
                })
                .await
                .flatten()
                .is_ok()
                    && ask_checkout(&path).await.is_ok()
                    && !matches!(git::registered_worktrees(&path, &common).await, Err(error) if error.unavailable)
            })
            .buffer_unordered(PLACES_ASKED_AT_ONCE)
            .any(std::future::ready)
            .await
    }

    /// Rereads the known checkouts that are due and reports only those that changed or disappeared.
    pub async fn status(&self, schedule: &AgentSchedule) -> Result<(), String> {
        let _pass = self.pass.lock().await;
        let mounts = Mounts::read().await?;
        let rescan = {
            let state = self.state.lock().unwrap();
            state.retry_discovery
                || state.inventory.changed(&state.mounts, &mounts)
                || state.retry_status
                    && state.unavailable.iter().any(|path| {
                        state.inventory.checkouts.get(path).is_some_and(|checkout| {
                            !state.inventory.away(path, &state.mounts)
                                && !is_silent(path)
                                && !is_silent(checkout.common())
                                && !is_silent(&paths::join(path, ".git"))
                        })
                    })
        };
        let interval = Duration::from_secs(schedule.status_seconds);
        if rescan
            || self.until_quiet_are_due(interval).is_zero()
                && self.omitted_checkout_answered().await
        {
            self.scan_folders(Duration::from_secs(schedule.github_seconds))
                .await?;
            let mut state = self.state.lock().unwrap();
            state.read_in_use = state.read_quiet;
            state.searched = state.read_quiet;
            return Ok(());
        }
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

    pub async fn enable_github(&self) {
        if !self.github.initialized() {
            let cli = crate::machine::read_github_cli().await;
            if may_show_repositories() {
                let _ = self.github.set(github_reader(&cli));
            }
        }
    }

    pub async fn keep_github_current(&self, schedule: &AgentSchedule) {
        let Some(Some(github)) = self.github.get().filter(|_| schedule.dashboard_visible) else {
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

    pub async fn package_cache_checkouts(&self) -> Result<(Vec<String>, Vec<String>), String> {
        let folders = self.folders.lock().unwrap().clone();
        let found = discover_checkouts(&folders.roots, folders.archive_folder.as_deref()).await;
        let mut unavailable = found.silent;
        unavailable.extend(found.denied);
        let mounts = Mounts::read().await?;
        {
            let state = self.state.lock().unwrap();
            unavailable.extend(state.unavailable.iter().cloned());
            unavailable.extend(state.inventory.missing_mounts(&mounts));
        }
        let known = find_present(&self.locations()).await;
        unavailable.extend(known.unavailable);
        unavailable.extend(known.removed_paths);
        let roots: HashSet<_> = found
            .locations
            .into_iter()
            .chain(known.checkouts)
            .map(|location| location.path)
            .collect();
        Ok((roots.into_iter().collect(), unavailable))
    }

    pub fn locations(&self) -> Vec<CheckoutLocation> {
        let state = self.state.lock().unwrap();
        state
            .locations
            .iter()
            .filter(|location| !state.unavailable.contains(&location.path))
            .cloned()
            .collect()
    }

    /// The checkout at `path` from the last discovery walk, if any.
    pub fn locate(&self, path: &str) -> Option<CheckoutLocation> {
        let state = self.state.lock().unwrap();
        state
            .locations
            .iter()
            .find(|location| location.path == path && !state.unavailable.contains(path))
            .cloned()
    }

    pub async fn action_available(&self, common: &str, target: Option<&str>) -> bool {
        let Ok(mounts) = Mounts::read().await else {
            return false;
        };
        let (main, blocked) = {
            let state = self.state.lock().unwrap();
            let inventory = &state.inventory;
            if is_silent(common) || inventory.changed(&state.mounts, &mounts) {
                return false;
            }
            let blocked: HashSet<_> = inventory
                .saved_checkouts()
                .filter(|(path, checkout)| {
                    checkout.common() == common
                        && target.is_none_or(|target| path.as_str() == target)
                        && (state.unavailable.contains(*path)
                            || inventory.away(path, &state.mounts))
                })
                .map(|(path, _)| path.clone())
                .collect();
            if target.is_some() {
                return blocked.is_empty();
            }
            let Some(main) = state.locations.iter().find(|location| {
                location.common_directory == common
                    && location.worktree == crate::protocol::Worktree::Main
            }) else {
                return blocked.is_empty();
            };
            (main.path.clone(), blocked)
        };
        if blocked.contains(&main) {
            return false;
        }
        let Ok(trees) = git::registered_worktrees(&main, common).await else {
            return false;
        };
        !trees.iter().any(|tree| blocked.contains(&tree.path))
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

        self.report_changed(checkouts, &targets, Vec::new()).await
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
        let folders = self.folders.lock().unwrap().clone();

        if folders.is_empty() {
            return Ok(());
        }

        let found = match main {
            None => Vec::new(),
            Some(main) => {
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

        self.report_changed(checkouts, &found, removed_paths).await
    }
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    #[test]
    fn only_edit_times_can_wait_until_the_next_minute() {
        let content = |key: &str, time| Content {
            checkout: key.into(),
            edited: Some(Utc::from_millis(time)),
        };
        let mut sent = Sent {
            content: content("first", 100),
            changed_at: None,
            reported_at: Instant::now(),
        };

        assert!(!sent.needs_update(content("first", 200)));
        assert!(sent.needs_update(content("second", 200)));
        sent.reported_at -= Duration::from_secs(60);
        assert!(sent.needs_update(content("first", 200)));
        assert!(!sent.needs_update(content("first", 100)));
    }

    #[tokio::test]
    async fn a_readable_replacement_folder_can_receive_new_checkouts() {
        let mut inventory: Inventory = serde_json::from_value(serde_json::json!({
            "checkouts": {},
            "folders": {"/": {"path": "/", "disk": {"point": "/", "volume": "previous"}}}
        }))
        .unwrap();
        let mounts = Mounts::read().await.unwrap();
        let roots = inspect_roots(
            vec![("/".into(), "/".into(), FolderStatus::Folder)],
            &mut inventory,
            &mounts,
            &mut Vec::new(),
        );
        assert_eq!(roots[0].status, FolderStatus::Folder);
        assert!(!inventory.folder_away("/", &mounts));
    }

    #[tokio::test]
    async fn a_redirected_link_can_leave_a_missing_mount() {
        let mut inventory: Inventory = serde_json::from_value(serde_json::json!({
            "checkouts": {},
            "folders": {"/link": {"path": "/old/projects", "disk": {"point": "/old", "volume": "original"}}}
        })).unwrap();
        let mounts = Mounts::read().await.unwrap();
        inventory.check_mounts(&mounts);
        for (resolved, status, expected) in [
            (
                "/old/projects",
                FolderStatus::Folder,
                FolderStatus::Unavailable,
            ),
            ("/link", FolderStatus::Missing, FolderStatus::Unavailable),
            ("/link", FolderStatus::Folder, FolderStatus::Folder),
            ("/new/projects", FolderStatus::Folder, FolderStatus::Folder),
        ] {
            let roots = inspect_roots(
                vec![("/link".into(), resolved.into(), status)],
                &mut inventory.clone(),
                &mounts,
                &mut Vec::new(),
            );
            assert_eq!(roots[0].status, expected);
        }
    }
}
