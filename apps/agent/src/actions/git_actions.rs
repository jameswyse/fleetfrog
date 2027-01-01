//! Fetching, pulling, switching, stashing, cloning and the branch trash.

use std::collections::{BTreeSet, HashSet};

use crate::cancel::Cancel;
use crate::git::{
    self, CheckoutLocation,
    remote::{cloneable_url, remote_identity},
};
use crate::paths::{self, DestinationCheck};
use crate::policy::load_clone_rules;
use crate::process::{CommandFailed, GitAction, GitError, run_git, run_git_action};
use crate::protocol::{
    ActionOutcome, ActionResult, BranchAtCommit, Count, DELETED_BRANCH_PREFIX, GitStatus, Head,
    RepositoryIdentity, SkipReason, SkippedBranch, failed, parse_deleted_ref, skipped, succeeded,
};
use crate::silent_drives::ask;
use crate::time::{Utc, stash_date};

use super::Context;
use super::detached::keep_detached_commits;
use super::stashes::{
    UntrackedFiles, check_stash_empties_no_drive, check_stash_saves_every_edit,
    say_where_changes_went, stash_including_untracked, stash_tip, trash_new_stash,
};

/// Why a pull would skip this checkout, or None when it can go ahead. A pull only fast-forwards,
/// so the checkout must be on a branch with an upstream, with nothing to push and no changes to
/// tracked files. Shared with the dashboard as `pullBlocker`.
pub fn pull_blocker(git: &GitStatus) -> Option<SkipReason> {
    if let Some(operation) = git.operation {
        return Some(SkipReason::OperationInProgress { operation });
    }

    let upstream = match &git.head {
        Head::Detached { .. } => return Some(SkipReason::Detached),
        Head::Unborn { .. } => return Some(SkipReason::NoCommits),
        Head::Branch { upstream: None, .. } => return Some(SkipReason::NoUpstream),
        Head::Branch {
            upstream: Some(upstream),
            ..
        } => upstream,
    };

    if upstream.gone {
        Some(SkipReason::UpstreamGone)
    } else if git.changed.total > 0 {
        Some(SkipReason::UncommittedChanges {
            files: git.changed.total,
        })
    } else if upstream.ahead > 0 {
        Some(SkipReason::UnpushedCommits {
            commits: upstream.ahead,
        })
    } else {
        None
    }
}

/// Why stashing would be skipped, or None. Shared with the dashboard as `stashBlocker`.
pub fn stash_blocker(git: &GitStatus) -> Option<SkipReason> {
    if let Some(operation) = git.operation {
        Some(SkipReason::OperationInProgress { operation })
    } else if matches!(git.head, Head::Unborn { .. }) {
        Some(SkipReason::NoCommits)
    } else if git.changed.total + git.untracked.total == 0 {
        Some(SkipReason::NothingToStash)
    } else {
        None
    }
}

pub fn discard_blocker(git: &GitStatus) -> Option<SkipReason> {
    match stash_blocker(git) {
        Some(SkipReason::NothingToStash) => Some(SkipReason::NoChanges),
        blocker => blocker,
    }
}

/// Why switching to `branch` can't happen, or None. Shared with the dashboard as `switchBlocker`.
pub fn switch_blocker(git: &GitStatus, branch: &str) -> Option<SkipReason> {
    if let Some(operation) = git.operation {
        return Some(SkipReason::OperationInProgress { operation });
    }

    if git.head.name() == Some(branch) {
        return Some(SkipReason::AlreadyOnBranch);
    }

    let listed = git
        .branches
        .items
        .iter()
        .any(|listed| listed.name == branch);

    // A branch past the end of a truncated list may still exist, so only a full list can rule it out.
    (!listed && git.branches.items.len() as Count == git.branches.total)
        .then_some(SkipReason::NoSuchBranch)
}

async fn fetch_all(location: &CheckoutLocation, context: &Context<'_>) -> Result<(), GitError> {
    // Tags stay, even where the user's configuration would prune them.
    run_git_action(
        GitAction::new(
            &location.path,
            &["fetch", "--all", "--prune", "--no-prune-tags", "--progress"],
            context.output,
        ),
        context.cancel,
    )
    .await
}

/// Fetches every remote of the repository. Worktrees share remote-tracking refs, so one is enough.
pub async fn fetch_repository(
    location: &CheckoutLocation,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    fetch_all(location, context).await?;

    Ok(succeeded(ActionResult::Fetched))
}

async fn checked_status(
    location: &CheckoutLocation,
    status: Result<GitStatus, CommandFailed>,
    context: &Context<'_>,
    pull_key: Option<&str>,
) -> Result<Option<GitStatus>, CommandFailed> {
    let guard = context.guard;
    let Some(key) = pull_key.or_else(|| guard.map(|review| review.repository_key.as_str())) else {
        return status.map(Some);
    };
    let Some(live) = git::locate_checkout(&location.path).await else {
        return Ok(None);
    };

    if live.path != location.path
        || live.common_directory != location.common_directory
        || live.identity.key() != key
    {
        return Ok(None);
    }

    let status = status?;
    if let Some(review) = guard {
        if review.repository_key != key
            || review.branch.as_deref() != status.head.name()
            || review.commit.as_ref() != status.last_commit.as_ref().map(|commit| &commit.sha)
            || review.upstream.as_ref().is_some_and(|name| {
                !matches!(&status.head, Head::Branch { upstream: Some(upstream), .. } if upstream.name == *name)
            })
        {
            return Ok(None);
        }

        if let Some(changes) = &review.changes
            && (status.changed.total != changes.changed.len() as Count
                || status.untracked.total != changes.untracked.len() as Count
                || status.untracked.items != changes.untracked
                || status.changed.items.len() != changes.changed.len()
                || status
                    .changed
                    .items
                    .iter()
                    .zip(&changes.changed)
                    .any(|(file, expected)| {
                        file.path != expected.path
                            || file.original_path != expected.original_path
                            || file.staged != expected.staged
                            || file.unstaged != expected.unstaged
                    }))
        {
            return Ok(None);
        }
    }

    Ok(Some(status))
}

/// Fetches and fast-forwards the checked-out branch. The checkout's state is checked before the
/// fetch and again after it, so changes made meanwhile still stop the pull.
pub async fn pull_checkout(
    location: &CheckoutLocation,
    repository_key: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let read = async || {
        checked_status(
            location,
            git::selected_status(location).await,
            context,
            Some(repository_key),
        )
        .await
    };
    let Some(before) = read().await? else {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    };
    if let Some(reason) = pull_blocker(&before) {
        return Ok(skipped(reason));
    }

    fetch_all(location, context).await?;

    let Some(status) = read().await? else {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    };
    if let Some(reason) = pull_blocker(&status) {
        return Ok(skipped(reason));
    }

    let behind = match &status.head {
        Head::Branch {
            upstream: Some(upstream),
            ..
        } => upstream.behind,
        _ => 0,
    };

    if behind == 0 {
        return Ok(succeeded(ActionResult::UpToDate));
    }

    if context.cancel.is_cancelled() {
        return Err(GitError::Interrupted);
    }

    let never_stopped = Cancel::new();

    // Git also refuses if the merge would overwrite an untracked or ignored file, or a change made
    // just now.
    run_git_action(
        GitAction::new(
            &location.path,
            &["merge", "--ff-only", "--no-overwrite-ignore", "@{upstream}"],
            context.output,
        ),
        &never_stopped,
    )
    .await?;

    Ok(succeeded(ActionResult::FastForwarded { commits: behind }))
}

pub async fn fast_forward_branch(
    location: &CheckoutLocation,
    repository_key: &str,
    branch: &BranchAtCommit,
    expected_upstream: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some(live) = git::locate_checkout(&location.path).await else {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    };
    if live.path != location.path
        || live.common_directory != location.common_directory
        || live.identity.key() != repository_key
        || !matches!(live.worktree, crate::protocol::Worktree::Main)
    {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }

    let reference = format!("refs/heads/{}", branch.name);
    run_git(&location.path, &["check-ref-format", &reference]).await?;
    let data = run_git(
        &location.path,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream)%00%(worktreepath)",
            "--",
            &reference,
        ],
    )
    .await?;
    let Some((sha, upstream_name, upstream, worktree)) = data.lines().find_map(|line| {
        let mut fields = line.split('\0');
        (fields.next()? == reference).then_some(())?;
        Some((
            fields.next()?,
            fields.next()?,
            fields.next()?,
            fields.next()?,
        ))
    }) else {
        return Ok(skipped(SkipReason::NoSuchBranch));
    };
    if !worktree.is_empty() {
        return Ok(skipped(SkipReason::BranchCheckedOut {
            branch: branch.name.clone(),
        }));
    }
    if sha != branch.sha || upstream_name != expected_upstream {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }
    if upstream.is_empty() {
        return Ok(skipped(SkipReason::NoUpstream));
    }
    let Some(tip) = ref_commit(&location.path, upstream).await else {
        return Ok(skipped(SkipReason::UpstreamGone));
    };
    let range = format!("{sha}...{tip}");
    let counts = run_git(
        &location.path,
        &["rev-list", "--left-right", "--count", &range, "--"],
    )
    .await?;
    let mut counts = counts.split_whitespace().flat_map(str::parse::<Count>);
    let (Some(ahead), Some(behind)) = (counts.next(), counts.next()) else {
        return Ok(failed(
            "Git did not report how far the branch is from its upstream.",
        ));
    };
    if ahead > 0 {
        return Ok(skipped(SkipReason::UnpushedCommits { commits: ahead }));
    }
    if behind == 0 {
        return Ok(succeeded(ActionResult::UpToDate));
    }
    if ref_commit(&location.path, &reference).await.as_deref() != Some(sha) {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }

    let update = format!("{tip}:{reference}");
    run_git_action(
        GitAction::new(
            &location.path,
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "--no-recurse-submodules",
                "--",
                ".",
                &update,
            ],
            context.output,
        ),
        &Cancel::new(),
    )
    .await?;

    Ok(succeeded(ActionResult::FastForwarded { commits: behind }))
}

/// The commit a ref points at, or None when there is no such ref.
pub async fn ref_commit(path: &str, name: &str) -> Option<String> {
    run_git(
        path,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{name}^{{commit}}"),
        ],
    )
    .await
    .ok()
    .map(|sha| sha.trim().to_string())
}

const NOTHING_STASHED: &str = "Git found no changes it could stash. Changes inside a submodule have to be stashed in the submodule.";
const NOTHING_DISCARDED: &str = "Git found no changes it could stash, so nothing was discarded. Changes inside a submodule have to be discarded in the submodule.";

async fn check_discard(path: &str, include_untracked: bool) -> Result<(), GitError> {
    let output = run_git(
        path,
        &["status", "--porcelain=v2", "-z", "--untracked-files=normal"],
    )
    .await?;
    let mut status = git::parse::parse_status(&output);
    if !include_untracked {
        status.untracked.items.clear();
        status.untracked.total = 0;
    }
    let remaining = status.changed.total + status.untracked.total;
    if remaining == 0 {
        return Ok(());
    }
    let paths = status
        .changed
        .items
        .iter()
        .map(|file| &file.path)
        .chain(&status.untracked.items)
        .take(5)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    Err(GitError::Failed(format!(
        "Git left changes in the checkout ({remaining} remaining). Check {paths} before trying again."
    )))
}

/// Files in a worktree's Git directory naming a branch an operation is part-way through.
const OPERATION_BRANCH_FILES: [&str; 3] = [
    "rebase-merge/head-name",
    "rebase-apply/head-name",
    "BISECT_START",
];

/// The branches any worktree of the repository has checked out, this one included, or is part-way
/// through rebasing or bisecting, when HEAD is detached but the branch is still in use.
async fn branches_in_use(location: &CheckoutLocation) -> Result<HashSet<String>, GitError> {
    let mut in_use: HashSet<String> = git::list_worktrees(&location.path)
        .await?
        .into_iter()
        .filter_map(|record| record.branch)
        .collect();

    for directory in git::git_directories(&location.common_directory) {
        for file in OPERATION_BRANCH_FILES {
            if let Ok(text) = std::fs::read_to_string(paths::join(&directory, file)) {
                let text = text.trim();
                let name = text.strip_prefix("refs/heads/").unwrap_or(text);

                if !name.is_empty() {
                    in_use.insert(name.to_string());
                }
            }
        }
    }

    Ok(in_use)
}

/// Whether Git accepts `name` as a branch name, so it can't be read as anything else.
async fn is_branch_name(path: &str, name: &str) -> bool {
    run_git(path, &["check-ref-format", &format!("refs/heads/{name}")])
        .await
        .is_ok()
        && !name.starts_with('-')
}

/// Switches the checkout to one of its local branches, which no other worktree may have checked
/// out. Changes to tracked files are stashed first with `stash_changes`, moved to the trash with
/// `discard_changes`, and otherwise stop the switch. Commits only a detached HEAD holds go to the
/// trash.
pub async fn switch_branch(
    location: &CheckoutLocation,
    branch: &str,
    stash_changes: bool,
    discard_changes: bool,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    say_where_changes_went(location, async {
        let Some(status) = checked_status(
            location,
            git::read_git_status(location).await,
            context,
            None,
        )
        .await?
        else {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        };

        if let Some(reason) = switch_blocker(&status, branch) {
            return Ok(skipped(reason));
        }

        if !(is_branch_name(&location.path, branch).await
            && ref_commit(&location.path, &format!("refs/heads/{branch}"))
                .await
                .is_some())
        {
            return Ok(skipped(SkipReason::NoSuchBranch));
        }

        if branches_in_use(location).await?.contains(branch) {
            return Ok(skipped(SkipReason::BranchInUse));
        }

        let changed_files = status.changed.total;
        let (mut stashed_files, mut discarded_files) = (0, 0);

        if changed_files > 0 {
            if !stash_changes && !discard_changes {
                return Ok(skipped(SkipReason::UncommittedChanges {
                    files: changed_files,
                }));
            }

            let verb = if discard_changes {
                "Discarded"
            } else {
                "Stashed"
            };
            let message = format!(
                "{verb} from FleetFrog before switching to {branch} on {}",
                stash_date(Utc::now())
            );

            check_stash_saves_every_edit(&location.path).await?;
            check_stash_empties_no_drive(&location.path, UntrackedFiles::LeftInPlace).await?;

            let before = stash_tip(&location.path).await?;

            run_git_action(
                GitAction::new(
                    &location.path,
                    &["stash", "push", "--message", &message],
                    context.output,
                ),
                context.cancel,
            )
            .await?;

            if discard_changes {
                if !trash_new_stash(&location.path, before.as_deref(), context).await? {
                    return Ok(failed(NOTHING_DISCARDED));
                }
                check_discard(&location.path, false).await?;
                discarded_files = changed_files;
            } else if stash_tip(&location.path).await? != before {
                stashed_files = changed_files;
            }
        }

        let saved_commits = if matches!(status.head, Head::Detached { .. }) {
            keep_detached_commits(&location.path, "HEAD", context).await?
        } else {
            0
        };

        run_git_action(
            GitAction::new(
                &location.path,
                &["switch", "--no-guess", "--no-overwrite-ignore", branch],
                context.output,
            ),
            context.cancel,
        )
        .await?;

        Ok(succeeded(ActionResult::Switched {
            branch: branch.to_string(),
            stashed_files,
            discarded_files,
            saved_commits,
        }))
    })
    .await
}

/// Stashes every change, untracked files included, so the working tree is clean and the changes
/// can be brought back with `git stash pop`. Ignored files stay where they are.
pub async fn stash_changes(
    location: &CheckoutLocation,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    say_where_changes_went(location, async {
        let Some(status) = checked_status(
            location,
            git::selected_status(location).await,
            context,
            None,
        )
        .await?
        else {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        };

        if let Some(reason) = stash_blocker(&status) {
            return Ok(skipped(reason));
        }

        check_stash_saves_every_edit(&location.path).await?;

        let message = format!("Stashed from FleetFrog on {}", stash_date(Utc::now()));
        let before = stash_tip(&location.path).await?;

        stash_including_untracked(&location.path, &message, context).await?;

        if stash_tip(&location.path).await? == before {
            return Ok(failed(NOTHING_STASHED));
        }

        Ok(succeeded(ActionResult::Stashed {
            files: status.changed.total + status.untracked.total,
        }))
    })
    .await
}

pub async fn discard_changes(
    location: &CheckoutLocation,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    say_where_changes_went(location, async {
        let Some(status) = checked_status(
            location,
            git::read_git_status(location).await,
            context,
            None,
        )
        .await?
        else {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        };

        if let Some(reason) = discard_blocker(&status) {
            return Ok(skipped(reason));
        }

        check_stash_saves_every_edit(&location.path).await?;

        let message = format!("Discarded from FleetFrog on {}", stash_date(Utc::now()));
        let before = stash_tip(&location.path).await?;

        stash_including_untracked(&location.path, &message, context).await?;

        if !trash_new_stash(&location.path, before.as_deref(), context).await? {
            return Ok(failed(NOTHING_DISCARDED));
        }

        check_discard(&location.path, true).await?;
        Ok(succeeded(ActionResult::Discarded {
            files: status.changed.total + status.untracked.total,
        }))
    })
    .await
}

/// Why a clone destination was refused, for each way it can fail the path checks.
pub fn destination_problem(check: &DestinationCheck) -> Option<&'static str> {
    match check {
        DestinationCheck::Valid { .. } => None,
        DestinationCheck::NotAbsolute => {
            Some("The destination must be an absolute path or start with ~.")
        }
        DestinationCheck::Hidden => {
            Some("The destination can't be in a hidden folder or contain . or .. segments.")
        }
        DestinationCheck::OutsideRoots => {
            Some("The destination must be inside one of this machine's repository folders.")
        }
        DestinationCheck::InArchive => Some("The destination can't be in the Archive folder."),
    }
}

fn allowed_clone_host(hosts: &[String], url: &str) -> bool {
    if !url.starts_with("https://") && url.contains(['[', ']', '%']) {
        return false;
    }
    let allowed = |host: &str| {
        hosts
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(host))
    };
    if url.contains("://") {
        return matches!(remote_identity(url), Some(RepositoryIdentity::Remote { host, .. }) if allowed(&host));
    }
    let Some((authority, path)) = url.split_once(':') else {
        return false;
    };
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    !path.starts_with(':') && !host.is_empty() && allowed(host)
}

async fn restrict_clone_host(
    action: &mut GitAction<'_>,
    hosts: &[String],
    url: &str,
) -> Result<(), GitError> {
    if !allowed_clone_host(hosts, url) {
        return Err(GitError::Failed(
            "This machine's clone.hosts rule doesn't allow that remote host.".into(),
        ));
    }
    let keys = run_git(action.cwd, &["config", "--list", "--name-only", "--null"]).await?;
    if keys.split('\0').any(|key| key.starts_with("includeif.")) {
        return Err(GitError::Failed(
            "This machine's clone.hosts rule can't verify conditional Git settings.".into(),
        ));
    }
    let rewritten = run_git(action.cwd, &["ls-remote", "--get-url", "--", url]).await?;
    let remote = rewritten.trim_end();
    if cloneable_url(remote).as_deref() != Some(remote) || !allowed_clone_host(hosts, remote) {
        return Err(GitError::Failed(
            "This machine's clone.hosts rule doesn't allow the remote Git would use.".into(),
        ));
    }
    if remote.starts_with("https://") {
        let setting = "http.followRedirects=false";
        let redirects = run_git(
            action.cwd,
            &[
                "-c",
                setting,
                "config",
                "--get-urlmatch",
                "http.followRedirects",
                remote,
            ],
        )
        .await?;
        if redirects.trim() != "false" {
            return Err(GitError::Failed(
                "This machine's clone.hosts rule doesn't allow Git to follow redirects.".into(),
            ));
        }
        action.args.splice(0..0, ["-c".into(), setting.into()]);
    }
    Ok(())
}

fn allowed_clone_destination(folders: &[String], target: &str, resolved: &str, home: &str) -> bool {
    folders.iter().any(|folder| {
        let paths::FolderPathCheck::Valid(folder) = paths::check_folder_path(folder, home) else {
            return false;
        };
        paths::is_below(target, &folder)
            && paths::resolve_existing(&folder).is_ok_and(|root| paths::is_below(resolved, &root))
    })
}

/// Why a destination that passed the path checks still can't be cloned into, or None when it can.
/// Its discovery folder must exist, it must not, and with symbolic links resolved it must still
/// pass the path checks, so a link can't lead the clone elsewhere.
pub(super) fn clone_destination_problem(
    target: &str,
    root: &str,
    home: &str,
    archive: Option<&str>,
    destinations: Option<&[String]>,
) -> std::io::Result<Option<String>> {
    if !std::fs::metadata(root).is_ok_and(|found| found.is_dir()) {
        return Ok(Some(format!(
            "The repository folder {root} doesn't exist on this machine."
        )));
    }

    if std::fs::symlink_metadata(target).is_ok() {
        return Ok(Some(format!("{target} already exists.")));
    }

    let resolved_root = std::fs::canonicalize(root)?.to_string_lossy().into_owned();
    let resolved = paths::resolve_existing(target)?;
    if let Some(folders) = destinations
        && !allowed_clone_destination(folders, target, &resolved, home)
    {
        return Ok(Some(
            "This machine's clone.destinations rule doesn't allow that folder.".into(),
        ));
    }
    let check = paths::check_clone_destination(&resolved, home, &[resolved_root], archive);

    Ok(destination_problem(&check).map(String::from))
}

/// Clones a remote into a new folder inside a discovery folder, checking out its default branch.
/// The destination has already passed the path checks.
pub async fn clone_repository(
    url: &str,
    target: &str,
    root: &str,
    home: &str,
    archive: Option<&str>,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    // The URL must already be in the shared form, so nothing else is quietly rewritten.
    if cloneable_url(url).as_deref() != Some(url) {
        return Ok(failed(
            "Only HTTPS and SSH remotes without credentials can be cloned.",
        ));
    }

    let rules = match load_clone_rules() {
        Ok(rules) => rules,
        Err(reason) => return Ok(failed(reason)),
    };
    let mut action = GitAction::new(
        home,
        &["clone", "--progress", "--", url, target],
        context.output,
    );

    if let Some(hosts) = &rules.hosts {
        action.args.insert(1, "--template=".into());
        restrict_clone_host(&mut action, hosts, url).await?;
    }

    let root = paths::expand_home(root, home);
    let problem = {
        let destinations = rules.destinations;
        let [target, root, home] = [target, &root, home].map(String::from);
        let archive = archive.map(String::from);

        ask(&root.clone(), move || {
            clone_destination_problem(
                &target,
                &root,
                &home,
                archive.as_deref(),
                destinations.as_deref(),
            )
        })
        .await
        .map_err(CommandFailed::from)?
        .unwrap_or_else(|error| Some(format!("Couldn't check the destination: Error: {error}")))
    };

    if let Some(problem) = problem {
        return Ok(failed(problem));
    }

    if !crate::checkout_disks::destinations_available(&[target]).await {
        return Ok(failed(crate::silent_drives::NOT_ANSWERING));
    }

    // Only the transports the URL check allows, including for anything the clone fetches.
    action.environment = &[("GIT_ALLOW_PROTOCOL", "https:ssh")];
    run_git_action(action, context.cancel).await?;

    Ok(succeeded(ActionResult::Cloned))
}

/// Why one requested branch must stay, or None when it can be deleted.
async fn branch_skip_reason(
    location: &CheckoutLocation,
    name: &str,
    sha: &str,
    in_use: &HashSet<String>,
) -> Option<SkipReason> {
    if !is_branch_name(&location.path, name).await {
        return Some(SkipReason::NoSuchBranch);
    }

    if in_use.contains(name) {
        return Some(SkipReason::BranchCheckedOut {
            branch: name.to_string(),
        });
    }

    (ref_commit(&location.path, &format!("refs/heads/{name}"))
        .await
        .as_deref()
        != Some(sha))
    .then(|| SkipReason::BranchChanged {
        branch: name.to_string(),
    })
}

fn deleted_branch_settings(deleted: &str) -> String {
    format!("fleetfrog-deleted.{deleted}")
}

async fn settings_in(path: &str, section: &str) -> Result<Vec<(String, String)>, GitError> {
    let listed = run_git(path, &["config", "--local", "--list", "-z"]).await?;

    Ok(listed
        .split_terminator('\0')
        .filter_map(|entry| {
            let (key, value) = entry.split_once('\n').unwrap_or((entry, "true"));
            let name = key.strip_prefix(section)?.strip_prefix('.')?;

            (!name.contains('.')).then(|| (name.to_string(), value.to_string()))
        })
        .collect())
}

async fn clear_settings(path: &str, section: &str) -> Result<(), GitError> {
    let names: BTreeSet<String> = settings_in(path, section)
        .await?
        .into_iter()
        .map(|(name, _)| name)
        .collect();

    for name in names {
        run_git(
            path,
            &["config", "--unset-all", &format!("{section}.{name}")],
        )
        .await?;
    }

    Ok(())
}

async fn copy_settings(path: &str, from: &str, to: &str) -> Result<(), GitError> {
    let settings = settings_in(path, from).await?;

    if settings.is_empty() {
        return Ok(());
    }

    clear_settings(path, to).await?;

    for (name, value) in &settings {
        run_git(path, &["config", "--add", &format!("{to}.{name}"), value]).await?;
    }

    Ok(())
}

/// Moves branches to the trash: each is kept as `refs/fleetfrog/deleted/<time>/<name>` and removed
/// from `refs/heads` in one transaction, which Git applies only if every branch in it still points
/// at the commit the dashboard showed. A branch that moved or is in use by a worktree is left out
/// of the transaction and reported as skipped.
pub async fn delete_branches(
    location: &CheckoutLocation,
    branches: &[BranchAtCommit],
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let in_use = branches_in_use(location).await?;
    let mut deletable = Vec::new();
    let mut skipped_branches = Vec::new();

    for BranchAtCommit { name, sha } in branches {
        match branch_skip_reason(location, name, sha, &in_use).await {
            None => deletable.push((name.clone(), sha.clone())),
            Some(reason) => skipped_branches.push(SkippedBranch {
                branch: name.clone(),
                reason,
            }),
        }
    }

    if deletable.is_empty()
        && let Some(first) = skipped_branches.first()
    {
        return Ok(skipped(first.reason.clone()));
    }

    let deleted_at = Utc::now().millis();
    let mut input = String::new();

    for (name, sha) in &deletable {
        let deleted = format!("{DELETED_BRANCH_PREFIX}{deleted_at}/{name}");

        input.push_str(&format!(
            "create {deleted} {sha}\ndelete refs/heads/{name} {sha}\n"
        ));
    }

    let mut action = GitAction::new(&location.path, &["update-ref", "--stdin"], context.output);

    action.input = Some(input);
    run_git_action(action, context.cancel).await?;

    for (name, _) in &deletable {
        let branch = format!("branch.{name}");
        let kept = deleted_branch_settings(&format!("{DELETED_BRANCH_PREFIX}{deleted_at}/{name}"));

        let copied = copy_settings(&location.path, &branch, &kept).await.is_ok();
        let redundant = if copied { &branch } else { &kept };
        let _ = clear_settings(&location.path, redundant).await;
    }

    Ok(succeeded(ActionResult::BranchesDeleted {
        branches: deletable.len() as Count,
        skipped: skipped_branches,
    }))
}

/// The first of `name`, `name-restored`, `name-restored-2` and so on that no branch has.
async fn free_branch_name(path: &str, name: &str) -> String {
    let mut attempt = 1;

    loop {
        let candidate = match attempt {
            1 => name.to_string(),
            2 => format!("{name}-restored"),
            _ => format!("{name}-restored-{}", attempt - 1),
        };

        if ref_commit(path, &format!("refs/heads/{candidate}"))
            .await
            .is_none()
        {
            return candidate;
        }

        attempt += 1;
    }
}

/// Recreates a deleted branch at its commit, as `name-restored` when a branch with its name exists
/// now.
pub async fn restore_branch(
    location: &CheckoutLocation,
    deleted: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let Some((name, _)) = parse_deleted_ref(deleted) else {
        return Ok(skipped(SkipReason::NotInTrash));
    };
    let Some(sha) = ref_commit(&location.path, deleted).await else {
        return Ok(skipped(SkipReason::NotInTrash));
    };

    if !is_branch_name(&location.path, &name).await {
        return Ok(skipped(SkipReason::NotInTrash));
    }

    let branch = free_branch_name(&location.path, &name).await;
    let kept = deleted_branch_settings(deleted);

    copy_settings(&location.path, &kept, &format!("branch.{branch}")).await?;

    let mut action = GitAction::new(&location.path, &["update-ref", "--stdin"], context.output);

    action.input = Some(format!(
        "create refs/heads/{branch} {sha}\ndelete {deleted} {sha}\n"
    ));
    run_git_action(action, context.cancel).await?;

    let _ = clear_settings(&location.path, &kept).await;

    Ok(succeeded(ActionResult::Restored {
        path: None,
        branch: Some(branch),
    }))
}

/// Forgets a deleted branch. Its commits go once Git's garbage collection finds them unreachable.
pub async fn purge_branch(
    location: &CheckoutLocation,
    deleted: &str,
    context: &Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let sha = match parse_deleted_ref(deleted) {
        None => None,
        Some(_) => ref_commit(&location.path, deleted).await,
    };
    let Some(sha) = sha else {
        return Ok(skipped(SkipReason::NotInTrash));
    };

    run_git_action(
        GitAction::new(
            &location.path,
            &["update-ref", "-d", deleted, &sha],
            context.output,
        ),
        context.cancel,
    )
    .await?;

    let _ = clear_settings(&location.path, &deleted_branch_settings(deleted)).await;

    Ok(succeeded(ActionResult::Purged))
}
