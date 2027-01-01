//! Runs the hub's action requests on this machine. Each action is checked against the owner's
//! policy when it arrives, waits for any other action on the same repository and, if it uses the
//! network, for a network slot, then reports its progress and outcome. Every step is recorded in
//! the audit log.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use std::panic::AssertUnwindSafe;

use futures_util::FutureExt;
use tokio::sync::Semaphore;

use crate::audit::{self, AuditEntry};
use crate::borrowed_objects::borrowing_clones;
use crate::cancel::Cancel;
use crate::git::CheckoutLocation;
use crate::hub::rpc::HubClient;
use crate::inspect::{Fetch, inspect_checkout, inspect_worktree};
use crate::menu_bar::MenuBar;
use crate::output::ActionOutput;
use crate::paths::{self, DestinationCheck};
use crate::policy::load_policy;
use crate::process::GitError;
use crate::protocol::{
    ActionOutcome, ActionRequest, ActionResult, ActionUpdate, AgentRequest, BranchAtCommit,
    CleanupTarget, GitGuard, InspectionResult, Placement, SkipReason, StashAtCommit, Tier,
    TrashTarget, failed, skipped,
};
use crate::scanner::Scanner;
use crate::silent_drives::{NOT_ANSWERING, is_silent};

use super::archive::{Folders, archive_checkout, unarchive_checkout};
use super::git_actions::{
    clone_repository, delete_branches, destination_problem, discard_changes, fetch_repository,
    pull_checkout, purge_branch, restore_branch, stash_changes, switch_branch,
};
use super::stashes::{drop_stashes, purge_stash, restore_stash};
use super::trash::{delete_checkout, purge_checkout, restore_checkout, trash_checkout};
use super::worktree::remove_worktree;
use super::{Context, Interrupted, settle};

/// Fetches and clones that may use the network at once.
const NETWORK_CONCURRENCY: usize = 4;
/// How long a request waits for the agent's first discovery walk after it starts, which a slow or
/// busy machine can take a while over. It stays under the hub's wait for an inspection.
const DISCOVERY_WAIT: Duration = Duration::from_secs(120);
const NOT_DISCOVERED: &str = "This machine's agent hasn't finished finding its checkouts since it started. Try again once it has.";
const PROGRESS_INTERVAL: Duration = Duration::from_secs(1);

/// An action resolved against this machine.
enum Work {
    ClearRebuildable(CheckoutLocation, Vec<crate::protocol::BuildFolder>),
    Fetch(CheckoutLocation),
    Pull(CheckoutLocation, String),
    FastForward(CheckoutLocation, String, BranchAtCommit, String),
    Switch {
        location: CheckoutLocation,
        branch: String,
        stash_changes: bool,
        discard_changes: bool,
    },
    Stash(CheckoutLocation),
    Discard(CheckoutLocation),
    DeleteBranches(CheckoutLocation, Vec<BranchAtCommit>),
    DropStashes(CheckoutLocation, Vec<StashAtCommit>),
    RestoreBranch(CheckoutLocation, String),
    PurgeBranch(CheckoutLocation, String),
    RestoreStash(CheckoutLocation, String),
    PurgeStash(CheckoutLocation, String),
    ShareArchive(CheckoutLocation, String),
    DeleteArchive(Box<super::shared::Record>),
    RestoreArchive(String, Box<super::shared::Record>),
    Archive(CheckoutLocation),
    Unarchive(CheckoutLocation),
    RemoveWorktree {
        repository: CheckoutLocation,
        worktree: String,
        delete_branch: Option<BranchAtCommit>,
        fingerprint: String,
        discard_changes: bool,
    },
    Trash {
        location: CheckoutLocation,
        fingerprint: String,
        remove_caches: bool,
    },
    Delete {
        location: CheckoutLocation,
        fingerprint: String,
        discard_unique_work: bool,
    },
    RestoreCheckout(String),
    PurgeCheckout(String),
    Clone {
        url: String,
        path: String,
        root: String,
    },
}

#[allow(
    clippy::large_enum_variant,
    reason = "a plan lives only while its action starts"
)]
enum Plan {
    /// Nothing on this machine matches the request, so it can't run at all.
    Refused(String),
    Ready {
        lock_key: String,
        network: bool,
        work: Work,
    },
}

struct Run {
    guard: Option<Box<GitGuard>>,
    cleanup: Option<Box<CleanupTarget>>,
    cancel: Cancel,
    by_owner: AtomicBool,
}

impl Run {
    fn new(
        ending: &Cancel,
        guard: Option<Box<GitGuard>>,
        cleanup: Option<Box<CleanupTarget>>,
    ) -> Self {
        Self {
            guard,
            cleanup,
            cancel: ending.child(),
            by_owner: AtomicBool::new(false),
        }
    }

    fn cancel(&self) {
        self.by_owner.store(true, Ordering::SeqCst);
        self.cancel.cancel();
    }
}

#[derive(Clone, Default)]
pub struct PendingReports(Arc<Mutex<Vec<(String, ActionUpdate)>>>);

impl PendingReports {
    async fn send(&self, client: &HubClient, run_id: &str, update: ActionUpdate) {
        let request = AgentRequest::ReportAction {
            run_id: run_id.into(),
            update,
        };
        if let Err(error) = client.call(&request).await {
            crate::log::warning("Could not report an action", error);
            if let AgentRequest::ReportAction {
                run_id,
                update: update @ ActionUpdate::Finished { .. },
            } = request
            {
                self.0.lock().unwrap().push((run_id, update));
            }
        }
    }

    pub async fn replay(&self, client: &HubClient) {
        let reports = std::mem::take(&mut *self.0.lock().unwrap());
        for (id, update) in reports {
            self.send(client, &id, update).await;
        }
    }
}

struct Shared {
    reports: PendingReports,
    scanner: Arc<Scanner>,
    client: Arc<HubClient>,
    folders: Arc<Mutex<Folders>>,
    trash_directory: String,
    menu_bar: MenuBar,
    home: String,
    slots: Arc<Semaphore>,
    repository_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    runs: Mutex<HashMap<String, Arc<Run>>>,
    /// Cancelled when the session ends, which interrupts queued and cancellable work.
    ending: Cancel,
}

#[derive(Clone)]
pub struct ActionRunner(Arc<Shared>);

/// Why the owner's policy refuses the tier now, as the reason to log and the outcome to report,
/// or None when it allows it. An unreadable policy allows nothing, and says so.
fn policy_refusal(tier: Tier) -> Option<(String, ActionOutcome)> {
    match load_policy() {
        Ok(policy) if !policy.allows(Tier::Repositories) => Some((
            "The repositories tier is not allowed".into(),
            skipped(SkipReason::RepositoriesOff),
        )),
        Ok(policy) if policy.allows(tier) => None,
        Ok(_) => Some((
            format!("The {} tier is not allowed", tier.as_str()),
            skipped(SkipReason::NotAllowed { tier }),
        )),
        Err(error) => {
            let message = format!(
                "This machine's policy can't be read, so it allows nothing: {}",
                error.message
            );

            Some((message.clone(), failed(message)))
        }
    }
}

/// An inspection fetches only when the owner allows Git actions, which cover fetching.
pub(super) fn inspection_fetch() -> Fetch {
    if load_policy().is_ok_and(|policy| policy.allows(Tier::Git)) {
        Fetch::Allowed
    } else {
        Fetch::NotAllowed
    }
}

/// Waits for `future` unless `cancel` fires first, which wins when both are ready.
async fn unless_cancelled<T>(cancel: &Cancel, future: impl Future<Output = T>) -> Option<T> {
    tokio::select! {
        biased;
        () = cancel.cancelled() => None,
        value = future => Some(value),
    }
}

/// The description of a panic, for an outcome the hub can show.
fn panic_message(panic: &(dyn std::any::Any + Send)) -> String {
    panic
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| {
            panic
                .downcast_ref::<&str>()
                .map(|message| message.to_string())
        })
        .unwrap_or_else(|| "a panic".into())
}

impl ActionRunner {
    pub fn new(
        scanner: Arc<Scanner>,
        client: Arc<HubClient>,
        folders: Arc<Mutex<Folders>>,
        trash_directory: String,
        reports: PendingReports,
        menu_bar: MenuBar,
    ) -> ActionRunner {
        ActionRunner(Arc::new(Shared {
            reports,
            scanner,
            client,
            folders,
            trash_directory,
            menu_bar,
            home: paths::home(),
            slots: Arc::new(Semaphore::new(NETWORK_CONCURRENCY)),
            repository_locks: Mutex::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
            ending: Cancel::new(),
        }))
    }

    fn lock_for(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.0
            .repository_locks
            .lock()
            .unwrap()
            .entry(key.to_string())
            .or_default()
            .clone()
    }

    pub async fn send(&self, run_id: &str, update: ActionUpdate) {
        self.0.reports.send(&self.0.client, run_id, update).await;
    }

    async fn finish(&self, run_id: &str, outcome: ActionOutcome, output: Vec<String>) {
        audit::write(AuditEntry::ActionFinished {
            run_id: run_id.to_string(),
            outcome: outcome.clone(),
        });
        self.send(run_id, ActionUpdate::Finished { outcome, output })
            .await;
    }

    /// Reports a request the agent won't run. Nothing has changed, so no outcome is logged twice.
    async fn refuse(
        &self,
        run_id: &str,
        request: &ActionRequest,
        reason: String,
        outcome: ActionOutcome,
    ) {
        audit::write(AuditEntry::ActionRefused {
            run_id: run_id.to_string(),
            request: request.clone(),
            reason,
        });
        self.send(
            run_id,
            ActionUpdate::Finished {
                outcome,
                output: Vec::new(),
            },
        )
        .await;
    }

    /// Waits for the first discovery walk, returning false if it takes too long.
    pub async fn wait_for_discovery(&self) -> bool {
        tokio::time::timeout(DISCOVERY_WAIT, self.0.scanner.discovered())
            .await
            .is_ok()
    }

    fn plan(&self, request: &ActionRequest) -> Plan {
        let scanner = &self.0.scanner;
        let no_checkout =
            |path: &str| Plan::Refused(format!("This machine has no checkout at {path}."));
        let at_checkout =
            |path: &str, network: bool, work: fn(CheckoutLocation) -> Work| match scanner
                .locate(path)
            {
                None => no_checkout(path),
                // Worktrees share one repository, and Git locks it while fetching or merging.
                Some(location) => Plan::Ready {
                    lock_key: location.common_directory.clone(),
                    network,
                    work: work(location),
                },
            };
        let with_location =
            |path: &str, network: bool, work: &dyn Fn(CheckoutLocation) -> Work| match scanner
                .locate(path)
            {
                None => no_checkout(path),
                Some(location) => Plan::Ready {
                    lock_key: location.common_directory.clone(),
                    network,
                    work: work(location),
                },
            };
        let trash_item = |id: &str, work: Work| Plan::Ready {
            lock_key: format!("trash:{id}"),
            network: false,
            work,
        };

        match request {
            ActionRequest::ClearRebuildable { path, folders } => {
                with_location(path, true, &|location| {
                    Work::ClearRebuildable(location, folders.clone())
                })
            }
            ActionRequest::Fetch { path } => at_checkout(path, true, Work::Fetch),
            ActionRequest::Pull {
                path,
                repository_key,
            } => with_location(path, true, &|location| {
                Work::Pull(location, repository_key.clone())
            }),
            ActionRequest::FastForward {
                path,
                repository_key,
                branch,
                upstream,
            } => with_location(path, false, &|location| {
                Work::FastForward(
                    location,
                    repository_key.clone(),
                    branch.clone(),
                    upstream.clone(),
                )
            }),
            ActionRequest::Switch {
                path,
                branch,
                stash_changes,
                discard_changes,
            } => with_location(path, false, &|location| Work::Switch {
                location,
                branch: branch.clone(),
                stash_changes: *stash_changes,
                discard_changes: *discard_changes,
            }),
            ActionRequest::Stash { path } => at_checkout(path, false, Work::Stash),
            ActionRequest::Discard { path } => at_checkout(path, false, Work::Discard),
            ActionRequest::DeleteBranches { path, branches } => {
                with_location(path, false, &|location| {
                    Work::DeleteBranches(location, branches.clone())
                })
            }
            ActionRequest::DropStashes { path, stashes } => {
                with_location(path, false, &|location| {
                    Work::DropStashes(location, stashes.clone())
                })
            }
            ActionRequest::RemoveWorktree {
                path,
                worktree,
                delete_branch,
                fingerprint,
                discard_changes,
            } => match self.0.scanner.worktree_repository(path, worktree) {
                None => no_checkout(path),
                Some(repository) => Plan::Ready {
                    lock_key: repository.common_directory.clone(),
                    network: false,
                    work: Work::RemoveWorktree {
                        repository,
                        worktree: worktree.clone(),
                        delete_branch: delete_branch.clone(),
                        fingerprint: fingerprint.clone(),
                        discard_changes: *discard_changes,
                    },
                },
            },
            ActionRequest::ShareArchive { path, fingerprint } => {
                with_location(path, true, &|location| {
                    Work::ShareArchive(location, fingerprint.clone())
                })
            }
            ActionRequest::DeleteArchive { record } => Plan::Ready {
                lock_key: format!("archive:{}", record.id),
                network: true,
                work: Work::DeleteArchive(record.clone()),
            },
            ActionRequest::RestoreArchive { path, record } => Plan::Ready {
                lock_key: format!("clone:{path}"),
                network: true,
                work: Work::RestoreArchive(path.clone(), record.clone()),
            },
            ActionRequest::Archive { path } | ActionRequest::Unarchive { path } => {
                let archiving = matches!(request, ActionRequest::Archive { .. });

                match scanner.locate(path) {
                    Some(location)
                        if matches!(location.placement, Placement::Archive { .. }) != archiving =>
                    {
                        Plan::Ready {
                            lock_key: location.common_directory.clone(),
                            network: false,
                            work: if archiving {
                                Work::Archive(location)
                            } else {
                                Work::Unarchive(location)
                            },
                        }
                    }
                    _ => Plan::Refused(format!(
                        "This machine has no {}checkout at {path}.",
                        if archiving { "" } else { "archived " }
                    )),
                }
            }
            ActionRequest::Trash {
                path,
                fingerprint,
                remove_caches,
            } => with_location(path, false, &|location| Work::Trash {
                location,
                fingerprint: fingerprint.clone(),
                remove_caches: *remove_caches,
            }),
            // Deleting inspects the checkout again, fetching first.
            ActionRequest::Delete {
                path,
                fingerprint,
                discard_unique_work,
            } => with_location(path, true, &|location| Work::Delete {
                location,
                fingerprint: fingerprint.clone(),
                discard_unique_work: *discard_unique_work,
            }),
            ActionRequest::Restore { target } | ActionRequest::Purge { target } => {
                let restoring = matches!(request, ActionRequest::Restore { .. });

                match target {
                    TrashTarget::Branch { path, r#ref } => {
                        with_location(path, false, &|location| {
                            if restoring {
                                Work::RestoreBranch(location, r#ref.clone())
                            } else {
                                Work::PurgeBranch(location, r#ref.clone())
                            }
                        })
                    }
                    TrashTarget::Stash { path, r#ref } => with_location(path, false, &|location| {
                        if restoring {
                            Work::RestoreStash(location, r#ref.clone())
                        } else {
                            Work::PurgeStash(location, r#ref.clone())
                        }
                    }),
                    TrashTarget::Checkout { id } => trash_item(
                        id,
                        if restoring {
                            Work::RestoreCheckout(id.clone())
                        } else {
                            Work::PurgeCheckout(id.clone())
                        },
                    ),
                }
            }
            ActionRequest::Clone { url, destination } => {
                let folders = self.0.folders.lock().unwrap().clone();
                let check = paths::check_clone_destination(
                    destination,
                    &self.0.home,
                    &folders.roots,
                    folders.archive_folder.as_deref(),
                );

                match check {
                    DestinationCheck::Valid { path, root } => Plan::Ready {
                        lock_key: format!("clone:{path}"),
                        network: true,
                        work: Work::Clone {
                            url: url.clone(),
                            path,
                            root,
                        },
                    },
                    invalid => Plan::Refused(
                        destination_problem(&invalid)
                            .unwrap_or_default()
                            .to_string(),
                    ),
                }
            }
        }
    }

    /// Runs the planned work. Anything that moves, deletes or rewrites refs runs to the end once
    /// started, so its `cancel` is never cancelled.
    async fn perform(
        &self,
        run_id: &str,
        work: &Work,
        context: &Context<'_>,
    ) -> Result<ActionOutcome, Interrupted> {
        if let Some(target) = context.cleanup {
            if target.reviewed_ignored_stamp.is_some()
                && !matches!(work, Work::RemoveWorktree { .. })
            {
                return Ok(failed(
                    "Only worktree removal can include reviewed ignored files.",
                ));
            }
            let (location, path) = match work {
                Work::RemoveWorktree {
                    repository,
                    worktree,
                    delete_branch: None,
                    discard_changes: false,
                    ..
                } => (repository, worktree),
                Work::ClearRebuildable(location, _)
                | Work::Archive(location)
                | Work::Trash { location, .. }
                | Work::Delete {
                    location,
                    discard_unique_work: false,
                    ..
                } => (location, &location.path),
                _ => return Ok(failed("Clean up can't run this action or discard work.")),
            };
            if location.identity.key() != target.repository_key
                || location.placement != Placement::Repositories
            {
                return Ok(failed("This repository has changed since the disk scan."));
            }
            if let Work::ClearRebuildable(location, folders) = work {
                return settle(
                    super::cleanup::clear_rebuildable(location, folders, target, context).await,
                );
            }
            if let Err(error) = target.verify(path, &location.common_directory).await {
                return settle(Err(error));
            }
        }
        let shared = &self.0;
        let folders = || shared.folders.lock().unwrap().clone();
        if context.guard.is_some()
            && let Work::Pull(location, _)
            | Work::Switch { location, .. }
            | Work::Stash(location)
            | Work::Discard(location) = work
            && folders().is_archived(&location.path).await
        {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        if let Work::FastForward(location, ..) = work
            && folders().is_archived(&location.path).await
        {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        let result: Result<ActionOutcome, GitError> = match work {
            Work::ClearRebuildable(..) => Ok(failed(
                "Measure this folder before clearing rebuildable files.",
            )),
            Work::Fetch(location) => fetch_repository(location, context).await,
            Work::Pull(location, key) => pull_checkout(location, key, context).await,
            Work::FastForward(location, key, branch, upstream) => {
                super::git_actions::fast_forward_branch(location, key, branch, upstream, context)
                    .await
            }
            Work::Switch {
                location,
                branch,
                stash_changes,
                discard_changes,
            } => switch_branch(location, branch, *stash_changes, *discard_changes, context).await,
            Work::Stash(location) => stash_changes(location, context).await,
            Work::Discard(location) => discard_changes(location, context).await,
            Work::DeleteBranches(location, branches) => {
                delete_branches(location, branches, context).await
            }
            Work::DropStashes(location, stashes) => drop_stashes(location, stashes, context).await,
            Work::RestoreBranch(location, name) => restore_branch(location, name, context).await,
            Work::PurgeBranch(location, name) => purge_branch(location, name, context).await,
            Work::RestoreStash(location, name) => restore_stash(location, name, context).await,
            Work::PurgeStash(location, name) => purge_stash(location, name, context).await,
            Work::ShareArchive(location, fingerprint) => {
                super::shared::archive(
                    location,
                    shared.home.clone(),
                    fingerprint.clone(),
                    shared.trash_directory.clone(),
                    async |record| {
                        self.0
                            .client
                            .call(AgentRequest::RegisterArchive {
                                run_id: run_id.into(),
                                record: Box::new(record),
                            })
                            .await
                            .is_ok_and(|reply| reply.as_bool() == Some(true))
                    },
                )
                .await
            }
            Work::DeleteArchive(record) => {
                Ok(
                    super::shared::delete(shared.home.clone(), *record.clone(), async || {
                        self.0
                            .client
                            .call(AgentRequest::BeginArchiveDeletion {
                                run_id: run_id.into(),
                            })
                            .await
                            .is_ok_and(|reply| reply.as_bool() == Some(true))
                    })
                    .await,
                )
            }
            Work::RestoreArchive(path, record) => {
                super::shared::restore(
                    shared.home.clone(),
                    folders(),
                    path.clone(),
                    *record.clone(),
                )
                .await
            }
            Work::Archive(location) => archive_checkout(location, &folders(), context).await,
            Work::Unarchive(location) => unarchive_checkout(location, &folders(), context).await,
            Work::RemoveWorktree {
                repository,
                worktree,
                delete_branch,
                fingerprint,
                discard_changes,
            } => {
                remove_worktree(
                    &folders(),
                    repository,
                    worktree,
                    fingerprint,
                    *discard_changes,
                    delete_branch.as_ref(),
                    context,
                )
                .await
            }
            Work::Trash {
                location,
                fingerprint,
                remove_caches,
            } => {
                trash_checkout(
                    location,
                    fingerprint,
                    *remove_caches,
                    &shared.trash_directory,
                    context,
                )
                .await
            }
            Work::Delete {
                location,
                fingerprint,
                discard_unique_work,
            } => {
                delete_checkout(
                    location,
                    fingerprint,
                    *discard_unique_work,
                    inspection_fetch(),
                    context,
                )
                .await
            }
            Work::RestoreCheckout(id) => {
                restore_checkout(&shared.trash_directory, id, context).await
            }
            Work::PurgeCheckout(id) => {
                purge_checkout(&shared.home, &shared.trash_directory, id, context).await
            }
            Work::Clone { url, path, root } => {
                let archive = folders().resolve().await.archive;

                clone_repository(url, path, root, &shared.home, archive.as_deref(), context).await
            }
        };

        settle(result)
    }

    /// Brings the hub's view up to date after an action, before its outcome is reported.
    async fn afterwards(&self, work: &Work, outcome: &ActionOutcome) -> Result<(), String> {
        let scanner = &self.0.scanner;
        let result = match outcome {
            ActionOutcome::Succeeded { result } => Some(result),
            _ => None,
        };

        match work {
            Work::Archive(location) | Work::Unarchive(location) => match result {
                Some(
                    ActionResult::Archived { path, .. } | ActionResult::Unarchived { path, .. },
                ) => {
                    scanner
                        .follow_repository(Some(&location.common_directory), Some(path))
                        .await
                }
                _ => scanner.rescan_repository(&location.common_directory).await,
            },
            Work::ShareArchive(location, _)
            | Work::Trash { location, .. }
            | Work::Delete { location, .. } => match result {
                Some(_) => {
                    scanner
                        .follow_repository(Some(&location.common_directory), None)
                        .await?;
                    scanner.report_trash().await
                }
                None => scanner.rescan_repository(&location.common_directory).await,
            },
            Work::RemoveWorktree { repository, .. } => {
                let common = &repository.common_directory;
                if result.is_some() {
                    let anchor = match repository.worktree {
                        crate::protocol::Worktree::Main => &repository.path,
                        crate::protocol::Worktree::Linked { .. } => common,
                    };
                    scanner.follow_repository(Some(common), Some(anchor)).await
                } else {
                    scanner.rescan_repository(common).await
                }
            }
            Work::RestoreCheckout(_) | Work::PurgeCheckout(_) => {
                if let Some(ActionResult::Restored {
                    path: Some(path), ..
                }) = result
                {
                    scanner.follow_repository(None, Some(path)).await?;
                }

                scanner.report_trash().await
            }
            Work::DeleteArchive(_) => Ok(()),
            Work::RestoreArchive(..) => match result {
                Some(ActionResult::Unarchived { path, .. }) => {
                    scanner.follow_repository(None, Some(path)).await
                }
                _ => Ok(()),
            },
            Work::Clone { path, .. } => match result {
                Some(_) => scanner.follow_repository(None, Some(path)).await,
                None => Ok(()),
            },
            Work::ClearRebuildable(location, _)
            | Work::Fetch(location)
            | Work::Pull(location, _)
            | Work::FastForward(location, ..)
            | Work::Switch { location, .. }
            | Work::Stash(location)
            | Work::Discard(location)
            | Work::DeleteBranches(location, _)
            | Work::DropStashes(location, _)
            | Work::RestoreBranch(location, _)
            | Work::PurgeBranch(location, _)
            | Work::RestoreStash(location, _)
            | Work::PurgeStash(location, _) => {
                scanner.rescan_repository(&location.common_directory).await
            }
        }
    }

    /// Sends Git's latest progress line whenever it changes, at most once a second.
    async fn report_progress(&self, run_id: &str, output: &ActionOutput) {
        let mut reported: Option<String> = None;

        loop {
            if let Some(line) = output
                .progress()
                .filter(|line| Some(line) != reported.as_ref())
            {
                reported = Some(line.clone());
                self.send(run_id, ActionUpdate::Progress { line }).await;
            }

            tokio::time::sleep(PROGRESS_INTERVAL).await;
        }
    }

    /// A cancelled action says so. One stopped by a lost connection can't, so only the log knows.
    async fn interrupted(&self, run_id: &str, by_owner: &AtomicBool, output: &ActionOutput) {
        if by_owner.load(Ordering::SeqCst) {
            self.finish(run_id, ActionOutcome::Cancelled, output.tail())
                .await;
        } else {
            audit::write(AuditEntry::ActionInterrupted {
                run_id: run_id.to_string(),
            });
        }
    }

    /// Checks the policy, waits for the repository and any network slot it needs, checks the
    /// policy again in case the owner changed it meanwhile, then runs the action and reports it.
    async fn execute(&self, run_id: &str, request: &ActionRequest, run: &Run) {
        let cancel = &run.cancel;
        let by_owner = &run.by_owner;
        let output = ActionOutput::new();
        if let Some((reason, outcome)) = policy_refusal(request.tier()) {
            return self.refuse(run_id, request, reason, outcome).await;
        }

        // Only a clone needs no checkout the agent has found.
        if !matches!(request, ActionRequest::Clone { .. }) {
            match unless_cancelled(cancel, self.wait_for_discovery()).await {
                None => return self.interrupted(run_id, by_owner, &output).await,
                Some(false) => {
                    return self
                        .refuse(
                            run_id,
                            request,
                            NOT_DISCOVERED.into(),
                            failed(NOT_DISCOVERED),
                        )
                        .await;
                }
                Some(true) => {}
            }
        }

        let (lock_key, network, work) = match self.plan(request) {
            Plan::Refused(message) => {
                return self
                    .refuse(run_id, request, message.clone(), failed(message))
                    .await;
            }
            Plan::Ready {
                lock_key,
                network,
                work,
            } => (lock_key, network, work),
        };

        if is_silent(&lock_key) {
            return self
                .refuse(run_id, request, NOT_ANSWERING.into(), failed(NOT_ANSWERING))
                .await;
        }

        // The repository lock is taken first, so a queued action never holds a network slot.
        let lock = self.lock_for(&lock_key);
        let Some(repository) = unless_cancelled(cancel, lock.lock()).await else {
            return self.interrupted(run_id, by_owner, &output).await;
        };
        let slot = if network
            || (run.cleanup.is_some() && matches!(work, Work::Archive(_) | Work::Trash { .. }))
        {
            match unless_cancelled(cancel, self.0.slots.clone().acquire_owned()).await {
                None => {
                    drop(repository);
                    return self.interrupted(run_id, by_owner, &output).await;
                }
                Some(permit) => permit.ok(),
            }
        } else {
            None
        };

        if let Some((reason, outcome)) = policy_refusal(request.tier()) {
            drop((slot, repository));
            return self.refuse(run_id, request, reason, outcome).await;
        }

        let available = match &work {
            Work::DeleteArchive(_) | Work::RestoreArchive(..) | Work::Clone { .. } => true,
            Work::ShareArchive(location, _)
            | Work::ClearRebuildable(location, _)
            | Work::Fetch(location)
            | Work::Pull(location, _)
            | Work::FastForward(location, ..)
            | Work::Stash(location)
            | Work::Switch { location, .. }
            | Work::RestoreBranch(location, _)
            | Work::RestoreStash(location, _)
            | Work::Discard(location) => {
                self.0
                    .scanner
                    .action_available(&lock_key, Some(&location.path))
                    .await
            }
            Work::Archive(_)
            | Work::Unarchive(_)
            | Work::Trash { .. }
            | Work::Delete { .. }
            | Work::RemoveWorktree { .. }
            | Work::DeleteBranches(..)
            | Work::DropStashes(..)
            | Work::PurgeBranch(..)
            | Work::PurgeStash(..)
            | Work::RestoreCheckout(_)
            | Work::PurgeCheckout(_) => self.0.scanner.action_available(&lock_key, None).await,
        };
        if !available {
            drop((slot, repository));
            return self
                .refuse(run_id, request, NOT_ANSWERING.into(), failed(NOT_ANSWERING))
                .await;
        }

        self.send(run_id, ActionUpdate::Started).await;
        audit::write(AuditEntry::ActionStarted {
            run_id: run_id.to_string(),
            request: request.clone(),
        });

        // An action that can't stop part-way can still be stopped before it starts.
        if cancel.is_cancelled() {
            drop((slot, repository));
            return self.interrupted(run_id, by_owner, &output).await;
        }

        let atomic = !matches!(work, Work::Fetch(_) | Work::Pull(..) | Work::Clone { .. });
        let never = Cancel::new();
        let context = Context {
            guard: run.guard.as_deref(),
            cleanup: run.cleanup.as_deref(),
            output: &output,
            cancel: if atomic { &never } else { cancel },
        };
        let performed = tokio::select! {
            performed = self.perform(run_id,&work, &context) => performed,
            _ = self.report_progress(run_id, &output) => unreachable!("progress reports never end"),
        };

        drop((slot, repository));

        let Ok(outcome) = performed else {
            return self.interrupted(run_id, by_owner, &output).await;
        };

        // The rescan goes first, so the hub has the checkout's new state by the time it hears the
        // outcome. The outcome is sent even when the rescan fails or a cancel arrives during it.
        let rescan = AssertUnwindSafe(self.afterwards(&work, &outcome)).catch_unwind();

        match unless_cancelled(&self.0.ending, rescan).await {
            Some(Ok(Err(error))) => crate::log::warning("Could not rescan after an action", error),
            Some(Err(panic)) => {
                crate::log::error("Rescanning after an action crashed", panic_message(&*panic));
            }
            Some(Ok(Ok(()))) | None => {}
        }

        self.finish(run_id, outcome, output.tail()).await;
    }

    /// Starts an action, unless one with this run id is already running.
    pub fn run(
        &self,
        run_id: String,
        request: ActionRequest,
        guard: Option<Box<GitGuard>>,
        cleanup: Option<Box<CleanupTarget>>,
    ) {
        let run = Arc::new(Run::new(&self.0.ending, guard, cleanup));

        {
            let mut runs = self.0.runs.lock().unwrap();

            if runs.contains_key(&run_id) {
                return;
            }

            runs.insert(run_id.clone(), run.clone());
        }

        let runner = self.clone();

        tokio::spawn(async move {
            let _shown = runner.0.menu_bar.show_action(&request);
            let inner = runner.clone();
            let id = run_id.clone();
            // A crash still ends the run, so the hub never waits on it forever.
            let crashed =
                tokio::spawn(async move { inner.execute(&id, &request, &run).await }).await;

            if let Err(error) = crashed
                && error.is_panic()
            {
                crate::log::error("An action crashed", &error);
                runner
                    .finish(
                        &run_id,
                        failed(format!("The agent hit an unexpected error: {error}")),
                        Vec::new(),
                    )
                    .await;
            }

            runner.0.runs.lock().unwrap().remove(&run_id);
        });
    }

    pub fn cancel(&self, run_id: &str) {
        if let Some(run) = self.0.runs.lock().unwrap().get(run_id) {
            run.cancel();
        }
    }

    /// Interrupts every action at the end of a session and waits for those that can't stop
    /// part-way to finish.
    pub async fn shut_down(&self) {
        self.0.ending.cancel();

        while !self.0.runs.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Inspects a checkout for the hub, or one of its linked worktrees, if the owner allows cleanup
    /// actions. It waits for the repository like an action, and for a network slot when it
    /// fetches. Every problem becomes a failed result the dashboard can show, including a crash.
    pub async fn inspect(
        &self,
        path: &str,
        worktree: Option<&str>,
        local_only: bool,
        shared_archive: bool,
    ) -> InspectionResult {
        if shared_archive {
            if policy_refusal(Tier::Cleanup).is_some() {
                return InspectionResult::Failed {
                    message: "Turn on “Clean up repos and package caches” on this machine first."
                        .into(),
                };
            }
            let source = if path.is_empty() {
                None
            } else if let Some(location) = self.0.scanner.locate(path) {
                Some(location)
            } else {
                return InspectionResult::Failed {
                    message: "Rescan this machine and choose a checkout.".into(),
                };
            };
            return super::shared::inspect(self.0.home.clone(), source).await;
        }
        match AssertUnwindSafe(self.inspect_now(path, worktree, local_only))
            .catch_unwind()
            .await
        {
            Ok(result) => result,
            Err(panic) => InspectionResult::Failed {
                message: format!(
                    "The agent hit an unexpected error: {}",
                    panic_message(&*panic)
                ),
            },
        }
    }

    pub async fn find_borrowing_clones(&self, path: &str) -> InspectionResult {
        let failed = |message: &str| InspectionResult::Failed {
            message: message.into(),
        };
        if policy_refusal(Tier::Cleanup).is_some() {
            return failed("“Clean up repos and package caches” is turned off on this machine.");
        }
        let scanner = &self.0.scanner;
        let found = unless_cancelled(&self.0.ending, async {
            if !self.wait_for_discovery().await {
                return Err(NOT_DISCOVERED);
            }
            let location = scanner
                .locate(path)
                .ok_or("Rescan this machine and choose a checkout.")?;
            if !scanner
                .action_available(&location.common_directory, None)
                .await
            {
                return Err(NOT_ANSWERING);
            }
            Ok(borrowing_clones(&location, &scanner.locations()).await)
        });
        match found.await {
            Some(Ok(clones)) => InspectionResult::BorrowingClones { clones },
            Some(Err(message)) => failed(message),
            None => failed("The inspection was stopped."),
        }
    }

    async fn inspect_now(
        &self,
        path: &str,
        worktree: Option<&str>,
        local_only: bool,
    ) -> InspectionResult {
        let failed = |message: String| InspectionResult::Failed { message };
        let stop = &self.0.ending;
        let stopped = || failed("The inspection was stopped.".into());

        if policy_refusal(Tier::Cleanup).is_some() {
            return failed(
                "“Clean up repos and package caches” is turned off on this machine.".into(),
            );
        }

        match unless_cancelled(stop, self.wait_for_discovery()).await {
            None => return stopped(),
            Some(false) => return failed(NOT_DISCOVERED.into()),
            Some(true) => {}
        }

        let no_checkout = || failed(format!("This machine has no checkout at {path}."));

        if let Some(worktree) = worktree {
            let Some(repository) = self.0.scanner.worktree_repository(path, worktree) else {
                return no_checkout();
            };

            if !self
                .0
                .scanner
                .action_available(&repository.common_directory, None)
                .await
            {
                return failed(NOT_ANSWERING.into());
            }

            let lock = self.lock_for(&repository.common_directory);
            let Some(_repository) = unless_cancelled(stop, lock.lock()).await else {
                return stopped();
            };

            let folders = self.0.folders.lock().unwrap().clone();
            let inspection = async {
                let survivor = crate::discovery::recovery_checkout(
                    &repository,
                    worktree,
                    &folders.roots,
                    folders.archive_folder.as_deref(),
                )
                .await?;
                inspect_worktree(&survivor.path, &repository.common_directory, worktree, stop).await
            }
            .await;
            return match inspection {
                Ok(Some(inspection)) => InspectionResult::WorktreeInspected { inspection },
                Ok(None) => failed(format!(
                    "{worktree} is no longer one of this checkout's worktrees."
                )),
                Err(GitError::Failed(message)) => failed(message),
                Err(GitError::Interrupted) => stopped(),
            };
        }

        let Some(location) = self.0.scanner.locate(path) else {
            return no_checkout();
        };

        if !self
            .0
            .scanner
            .action_available(&location.common_directory, None)
            .await
        {
            return failed(NOT_ANSWERING.into());
        }

        let fetch = if local_only {
            Fetch::LocalOnly
        } else {
            inspection_fetch()
        };
        let lock = self.lock_for(&location.common_directory);
        let Some(_repository) = unless_cancelled(stop, lock.lock()).await else {
            return stopped();
        };
        let _slot = if fetch == Fetch::Allowed {
            match unless_cancelled(stop, self.0.slots.clone().acquire_owned()).await {
                None => return stopped(),
                Some(permit) => permit.ok(),
            }
        } else {
            None
        };

        match inspect_checkout(&location, fetch, stop).await {
            Ok(mut inspection) => {
                let known = self.0.scanner.locations();
                let Some(clones) =
                    unless_cancelled(stop, borrowing_clones(&location, &known)).await
                else {
                    return stopped();
                };
                inspection.borrowing_clones = (clones.total > 0).then_some(clones);
                InspectionResult::Inspected { inspection }
            }
            Err(GitError::Failed(message)) => failed(message),
            Err(GitError::Interrupted) => stopped(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn a_new_connection_replays_only_unconfirmed_results() {
        use futures_util::{SinkExt, StreamExt};
        use serde_json::{Value, json};
        use tokio_tungstenite::tungstenite::Message;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = crate::config::AgentConfig {
            agent_url: format!("ws://{}", listener.local_addr().unwrap()),
            machine_id: "test".into(),
            token: "test".into(),
            certificate_pem: None,
        };
        let hub = tokio::spawn(async move {
            let mut received = Vec::new();
            for _ in 0..2 {
                let (tcp, _) = listener.accept().await.unwrap();
                let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
                while let Some(Ok(Message::Text(text))) = socket.next().await {
                    let request: Value = serde_json::from_str(&text).unwrap();
                    if request["_tag"] == "Ping" {
                        continue;
                    }
                    received.push(request["payload"].clone());
                    if received.len() == 1 {
                        break;
                    }
                    let reply =
                        json!({"_tag":"Exit","requestId":request["id"],"exit":{"_tag":"Success"}});
                    socket.send(Message::text(reply.to_string())).await.unwrap();
                }
            }
            received
        });
        let reports = PendingReports::default();
        let client = HubClient::connect(&config).await.unwrap();
        let finished = ActionUpdate::Finished {
            outcome: crate::protocol::succeeded(ActionResult::Purged),
            output: vec![],
        };
        reports.send(&client, "run", finished.clone()).await;
        reports.send(&client, "other", ActionUpdate::Started).await;
        client.close().await;
        let next = HubClient::connect(&config).await.unwrap();
        reports.replay(&next).await;
        reports.replay(&next).await;
        next.close().await;
        let expected = json!({"runId":"run","update":finished});
        assert_eq!(hub.await.unwrap(), [expected.clone(), expected]);
    }
}
