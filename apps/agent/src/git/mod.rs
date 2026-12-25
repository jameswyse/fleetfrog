//! Reading checkouts: where they are, what they are, and their Git status.

pub mod fingerprint;
pub mod parse;
pub mod remote;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use futures_util::{StreamExt, TryStreamExt, stream};
use tokio::sync::OnceCell;

use crate::paths;
use crate::process::{CommandFailed, run_git};
use crate::protocol::{
    BranchTip, Capped, Commit, Count, GitStatus, Head, LinkedWorktree, LocalBranch, Operation,
    Placement, RepositoryIdentity, Stash, Worktree, WorktreeState,
};
use crate::silent_drives::{self, Silent, answered};
use crate::time::Utc;

use parse::{LIST_LIMIT, ParsedBranch, ParsedRefs, REF_FORMAT, REF_PATTERNS, WorktreeRecord};

const STASH_LIMIT: usize = 50;

/// What discovery learns about a checkout. It changes rarely, so status passes reuse it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckoutLocation {
    pub path: String,
    pub identity: RepositoryIdentity,
    /// The main worktree's `origin`, in a form other machines can clone from.
    pub origin_url: Option<String>,
    pub worktree: Worktree,
    pub directory_name: String,
    pub placement: Placement,
    /// This worktree's own Git directory, which holds its HEAD and any operation in progress.
    pub git_directory: String,
    pub common_directory: String,
}

async fn read_origin(directory: &str) -> Option<String> {
    run_git(directory, &["config", "--get", "remote.origin.url"])
        .await
        .ok()
}

async fn identify(directory: &str, origin: Option<&str>) -> Option<RepositoryIdentity> {
    if let Some(identity) = origin.and_then(remote::remote_identity) {
        return Some(identity);
    }

    let roots = run_git(directory, &["rev-list", "--max-parents=0", "HEAD"])
        .await
        .ok()?;
    let mut shas: Vec<&str> = roots
        .trim()
        .split('\n')
        .filter(|sha| !sha.is_empty())
        .collect();

    shas.sort_unstable();
    shas.first().map(|sha| RepositoryIdentity::RootCommit {
        sha: sha.to_string(),
    })
}

fn main_path_of(common_directory: &str) -> String {
    common_directory
        .strip_suffix("/.git")
        .unwrap_or(common_directory)
        .to_owned()
}

/// Identifies the working tree at `directory`. Returns None for bare repositories and for
/// repositories with neither an `origin` remote nor any commits, which have no identity to share.
pub async fn locate_checkout(directory: &str) -> Option<CheckoutLocation> {
    let located = run_git(
        directory,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-dir",
            "--git-common-dir",
        ],
    )
    .await
    .ok()?;
    let mut lines = located.trim().split('\n');
    let toplevel = lines.next().unwrap_or("").to_string();
    let git_directory = lines.next().unwrap_or("").to_string();
    let common_directory = lines.next().unwrap_or("").to_string();
    let main = git_directory == common_directory;
    let main_path = if main {
        toplevel.clone()
    } else {
        main_path_of(&common_directory)
    };
    let worktree = if main {
        Worktree::Main
    } else {
        Worktree::Linked {
            main_path: main_path.clone(),
        }
    };
    // Worktrees share the main worktree's remote and history, so they share its identity. An orphan
    // or unborn branch in a linked worktree would otherwise split the repository.
    let main_origin = read_origin(&main_path).await;
    let identity = match identify(&main_path, main_origin.as_deref()).await {
        None if main_path != toplevel => {
            identify(&toplevel, read_origin(&toplevel).await.as_deref()).await
        }
        identity => identity,
    }?;

    Some(CheckoutLocation {
        path: toplevel,
        identity,
        origin_url: main_origin.as_deref().and_then(remote::cloneable_url),
        worktree,
        directory_name: paths::basename(&main_path),
        // Discovery marks checkouts it finds in the Archive folder as archived.
        placement: Placement::Repositories,
        git_directory,
        common_directory,
    })
}

fn is_commit_or_branch(head: &str) -> bool {
    let head = head.trim_end();

    head.starts_with("ref: refs/")
        || matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn unreadable_part(git_directory: &Path, common_directory: &Path) -> Option<PathBuf> {
    let has_head =
        |head: &PathBuf| std::fs::read_to_string(head).is_ok_and(|head| is_commit_or_branch(&head));
    let heads = [git_directory, common_directory].map(|directory| directory.join("HEAD"));
    let folders = ["objects", "refs"].map(|folder| common_directory.join(folder));

    heads.into_iter().find(|head| !has_head(head)).or_else(|| {
        folders
            .into_iter()
            .find(|folder| std::fs::read_dir(folder).is_err())
    })
}

struct GitDirectories {
    own: String,
    common: String,
}

fn find_damaged_git_directories(directory: &str) -> Option<GitDirectories> {
    let own = match git_file_target(directory) {
        Some(target) => target.canonicalize().ok()?,
        None => Path::new(directory).join(".git"),
    };
    let common = match std::fs::read_to_string(own.join("commondir")) {
        Ok(target) => own.join(target.trim_end()).canonicalize().ok()?,
        Err(_) => own.clone(),
    };

    unreadable_part(&own, &common)?;

    Some(GitDirectories {
        own: own.to_str()?.to_string(),
        common: common.to_str()?.to_string(),
    })
}

pub async fn locate_damaged_checkout(directory: &str) -> Option<CheckoutLocation> {
    let checkout = directory.to_string();
    let GitDirectories { own, common } =
        silent_drives::ask(directory, move || find_damaged_git_directories(&checkout))
            .await
            .ok()??;
    let config = paths::join(&common, "config");
    let origin = run_git(
        "/",
        &[
            "config",
            "--includes",
            "--file",
            &config,
            "--get",
            "remote.origin.url",
        ],
    )
    .await
    .ok()?;
    let main_path = if own == common {
        directory.to_string()
    } else {
        main_path_of(&common)
    };

    Some(CheckoutLocation {
        path: directory.to_string(),
        identity: remote::remote_identity(&origin)?,
        origin_url: remote::cloneable_url(&origin),
        directory_name: paths::basename(&main_path),
        worktree: if own == common {
            Worktree::Main
        } else {
            Worktree::Linked { main_path }
        },
        placement: Placement::Repositories,
        git_directory: own,
        common_directory: common,
    })
}

async fn explain_failure(location: &CheckoutLocation, error: CommandFailed) -> CommandFailed {
    let git_directory = location.git_directory.clone();
    let common_directory = location.common_directory.clone();
    let unreadable = silent_drives::ask(&location.common_directory, move || {
        unreadable_part(Path::new(&git_directory), Path::new(&common_directory))
    })
    .await;

    match unreadable {
        Ok(Some(part)) => CommandFailed {
            message: format!(
                "The repository is damaged. {} is missing or can't be read.",
                part.display()
            ),
        },
        _ => error,
    }
}

/// The files Git leaves in a worktree's Git directory while each operation waits to continue.
const OPERATION_MARKERS: [(&str, Operation); 6] = [
    ("rebase-merge", Operation::Rebase),
    ("rebase-apply", Operation::Rebase),
    ("MERGE_HEAD", Operation::Merge),
    ("CHERRY_PICK_HEAD", Operation::CherryPick),
    ("REVERT_HEAD", Operation::Revert),
    ("BISECT_LOG", Operation::Bisect),
];

fn read_operation(git_directory: &str) -> Option<Operation> {
    OPERATION_MARKERS
        .iter()
        .find(|(marker, _)| std::fs::metadata(paths::join(git_directory, marker)).is_ok())
        .map(|(_, operation)| *operation)
}

#[derive(Clone, Copy)]
struct FilesInGit {
    last_fetched_at: Option<Utc>,
    operation: Option<Operation>,
    never_linked: bool,
}

fn read_files_in_git(location: &CheckoutLocation) -> FilesInGit {
    let common_directory = std::path::Path::new(&location.common_directory);

    FilesInGit {
        last_fetched_at: read_last_fetch(&location.common_directory),
        operation: read_operation(&location.git_directory),
        never_linked: common_directory.is_dir() && !common_directory.join("worktrees").exists(),
    }
}

/// Every worktree's Git directory: the common one and each linked worktree's.
pub fn git_directories(common_directory: &str) -> Vec<String> {
    let linked = paths::join(common_directory, "worktrees");
    let mut directories = vec![common_directory.to_string()];

    if let Ok(entries) = std::fs::read_dir(&linked) {
        directories.extend(
            entries
                .flatten()
                .map(|entry| paths::join(&linked, &entry.file_name().to_string_lossy())),
        );
    }

    directories
}

/// When any worktree of the repository last fetched. `FETCH_HEAD` is per worktree, but every
/// worktree shares the remote-tracking refs a fetch updates.
fn read_last_fetch(common_directory: &str) -> Option<Utc> {
    git_directories(common_directory)
        .iter()
        .filter_map(|directory| {
            std::fs::metadata(paths::join(directory, "FETCH_HEAD"))
                .ok()?
                .modified()
                .ok()
        })
        .max()
        .map(|modified| {
            Utc::from_millis(
                modified
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|elapsed| elapsed.as_millis() as i64)
                    .unwrap_or(0),
            )
        })
}

async fn read_stashes(directory: &str) -> Result<Vec<Stash>, CommandFailed> {
    let limit = format!("--max-count={STASH_LIMIT}");
    let output = run_git(directory, &["stash", "list", &limit, "--format=%H%x00%gs"]).await?;

    Ok(output
        .split('\n')
        .filter(|line| !line.is_empty())
        .enumerate()
        .map(|(index, line)| {
            let (sha, message) = line.split_once('\0').unwrap_or((line, ""));

            Stash {
                index: index as Count,
                message: message.to_string(),
                sha: Some(sha.to_string()),
            }
        })
        .collect())
}

async fn read_commit(directory: &str, sha: &str) -> Result<Commit, CommandFailed> {
    let output = run_git(
        directory,
        &["log", "-1", "--format=%H%x00%cI%x00%s", sha, "--"],
    )
    .await?;
    let mut fields = output.trim_end().split('\0');
    let mut next = || fields.next().unwrap_or("").to_string();
    let (sha, committed_at, subject) = (next(), next(), next());

    Ok(Commit {
        sha,
        subject,
        committed_at: parse::commit_time(&committed_at),
    })
}

/// Counts of commits in no remote-tracking branch, by tip, for each repository. They only change
/// when the remote-tracking branches do, so status passes reuse them.
/// By common directory: the remote-tracking refs the counts were made against, and the counts by tip.
type LocalCommitCounts = HashMap<String, (String, HashMap<String, Count>)>;

static LOCAL_COMMITS: LazyLock<Mutex<LocalCommitCounts>> = LazyLock::new(Default::default);

async fn count_local_commits(
    location: &CheckoutLocation,
    remotes: &str,
    sha: &str,
) -> Result<Count, CommandFailed> {
    {
        let mut cache = LOCAL_COMMITS.lock().unwrap();
        let entry = cache.entry(location.common_directory.clone()).or_default();

        if entry.0 != remotes {
            *entry = (remotes.to_string(), HashMap::new());
        }

        if let Some(count) = entry.1.get(sha) {
            return Ok(*count);
        }
    }

    let output = run_shared_git(
        location,
        &["rev-list", "--count", sha, "--not", "--remotes", "--"],
    )
    .await?;
    let count = output.trim().parse().unwrap_or(0);
    let mut cache = LOCAL_COMMITS.lock().unwrap();

    if let Some(entry) = cache
        .get_mut(&location.common_directory)
        .filter(|entry| entry.0 == remotes)
    {
        entry.1.insert(sha.to_string(), count);
    }

    Ok(count)
}

/// Counts the commits up to `sha` that no branch, tag, remote or ref in `other_refs` has.
pub async fn count_commits_only_in(
    directory: &str,
    sha: &str,
    other_refs: &[&str],
) -> Result<Count, CommandFailed> {
    let refs = ["--not", "--branches", "--tags", "--remotes"];
    let args = [
        &["rev-list", "--count", sha],
        &refs[..],
        other_refs,
        &["--"],
    ]
    .concat();
    let output = run_git(directory, &args).await?;

    output.trim().parse().map_err(|_| CommandFailed {
        message: "Git could not count the detached commits.".into(),
    })
}

async fn run_shared_git(
    location: &CheckoutLocation,
    args: &[&str],
) -> Result<String, CommandFailed> {
    let shared = ["--git-dir", location.common_directory.as_str()];
    let directory: &[&str] = match location.worktree {
        Worktree::Main => &[],
        Worktree::Linked { .. } => &shared,
    };

    run_git(&location.path, &[directory, args].concat()).await
}

/// Adds to each branch where its tip is: in the default branch, on a remote, or only here. A tip is
/// on a remote exactly when no commit before it is only here.
async fn read_branch_tips(
    location: &CheckoutLocation,
    branches: Vec<ParsedBranch>,
    refs: &ParsedRefs,
) -> Result<Vec<LocalBranch>, CommandFailed> {
    let merged: HashSet<String> = match &refs.default_ref {
        None => HashSet::new(),
        Some(default_ref) => {
            let merged_flag = format!("--merged={default_ref}");

            run_shared_git(
                location,
                &[
                    "for-each-ref",
                    "refs/heads",
                    "--format=%(refname:lstrip=2)",
                    &merged_flag,
                ],
            )
            .await?
            .split('\n')
            .filter(|name| !name.is_empty())
            .map(String::from)
            .collect()
        }
    };
    let remotes = refs.remote_refs.join("\n");
    let mut seen = HashSet::new();
    let tips: Vec<String> = branches
        .iter()
        .map(|branch| branch.tip.sha.clone())
        .filter(|sha| seen.insert(sha.clone()))
        .collect();
    let local_commits: HashMap<String, Count> = stream::iter(tips)
        .map(|sha| {
            let remotes = &remotes;

            async move {
                count_local_commits(location, remotes, &sha)
                    .await
                    .map(|count| (sha, count))
            }
        })
        .buffered(4)
        .try_collect()
        .await?;

    Ok(branches
        .into_iter()
        .map(|branch| {
            let local_commits = local_commits[&branch.tip.sha];

            LocalBranch {
                upstream: branch.upstream,
                tip: Some(BranchTip {
                    merged: merged.contains(&branch.name),
                    pushed: local_commits == 0,
                    local_commits,
                    sha: branch.tip.sha,
                    subject: branch.tip.subject,
                    committed_at: branch.tip.committed_at,
                }),
                name: branch.name,
            }
        })
        .collect())
}

/// Every worktree of the repository at `directory`, the main one first.
pub async fn list_worktrees(directory: &str) -> Result<Vec<WorktreeRecord>, CommandFailed> {
    Ok(parse::parse_worktree_list(
        &run_git(directory, &["worktree", "list", "--porcelain"]).await?,
    ))
}

pub fn git_file_target(worktree: &str) -> Option<std::path::PathBuf> {
    let link = std::fs::read_to_string(paths::join(worktree, ".git")).ok()?;
    let target = std::path::Path::new(link.trim_end().strip_prefix("gitdir: ")?);
    Some(std::path::Path::new(worktree).join(target))
}

pub fn linked_git_file(git_directory: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    let link = std::fs::read_to_string(git_directory.join("gitdir"))?;

    Ok(git_directory.join(link.trim_end()))
}

pub fn links_back(worktree: &str, common_directory: &str) -> bool {
    let Some(target) = git_file_target(worktree) else {
        return false;
    };

    match (
        std::fs::canonicalize(target),
        std::fs::canonicalize(common_directory),
    ) {
        (Ok(target), Ok(common)) => target.to_string_lossy().starts_with(&format!(
            "{}/",
            paths::join(&common.to_string_lossy(), "worktrees")
        )),
        _ => false,
    }
}

/// The clone's linked worktrees, each with whether its folder is there and still linked.
pub async fn read_linked_worktrees(
    path: &str,
    common_directory: &str,
) -> Result<Vec<LinkedWorktree>, CommandFailed> {
    check_links(list_worktrees(path).await?, common_directory).await
}

async fn check_links(
    records: Vec<WorktreeRecord>,
    common_directory: &str,
) -> Result<Vec<LinkedWorktree>, CommandFailed> {
    let common = common_directory.to_string();

    Ok(silent_drives::ask(common_directory, move || read_links(records, &common)).await??)
}

fn read_links(
    records: Vec<WorktreeRecord>,
    common_directory: &str,
) -> Result<Vec<LinkedWorktree>, Silent> {
    records
        .into_iter()
        .skip(1)
        .map(|record| {
            let state = if record.prunable && matches!(std::fs::symlink_metadata(&record.path), Err(error) if error.kind() == std::io::ErrorKind::NotFound) {
                WorktreeState::Missing
            } else if links_back(&record.path, common_directory) {
                WorktreeState::Present
            } else {
                answered(std::fs::read_to_string(paths::join(&record.path, ".git")))?;
                WorktreeState::Broken
            };

            Ok(LinkedWorktree {
                path: record.path,
                branch: record.branch,
                state,
            })
        })
        .collect()
}

pub fn check_broken_worktrees(path: &str, trees: &[LinkedWorktree]) -> Result<(), CommandFailed> {
    for broken in trees
        .iter()
        .filter(|tree| tree.state == WorktreeState::Broken)
    {
        if let Some(folder) = std::iter::once(path)
            .chain(
                trees
                    .iter()
                    .filter(|tree| tree.state == WorktreeState::Present)
                    .map(|tree| tree.path.as_str()),
            )
            .find(|folder| paths::is_within(&broken.path, folder))
        {
            return Err(CommandFailed {
                message: format!(
                    "The broken worktree at {} is inside {folder}. Check which repository owns it and repair its link first.",
                    broken.path
                ),
            });
        }
    }
    Ok(())
}

pub fn count_linked_worktrees(worktrees: &[LinkedWorktree], state: WorktreeState) -> Count {
    worktrees.iter().filter(|tree| tree.state == state).count() as Count
}

fn capped<T>(mut items: Vec<T>) -> Capped<T> {
    let total = items.len() as Count;

    items.truncate(LIST_LIMIT);
    Capped { items, total }
}

#[derive(Clone)]
struct DetachedHead {
    unpushed_commits: Count,
    commit: Commit,
}

pub struct RepositoryRefs {
    worktrees: OnceCell<Vec<WorktreeRecord>>,
    stashes: OnceCell<Vec<Stash>>,
    detached_heads: Mutex<HashMap<String, DetachedHead>>,
    tips: Vec<Commit>,
    branches: Vec<LocalBranch>,
    refs: ParsedRefs,
}

impl RepositoryRefs {
    pub fn remote_commit(&self, branch: &str) -> Option<String> {
        let name = format!("refs/remotes/origin/{branch}");

        self.refs
            .remote_refs
            .iter()
            .filter_map(|remote| remote.split_once(' '))
            .find(|(remote, _)| *remote == name)
            .map(|(_, sha)| sha.to_string())
    }

    async fn read_detached_head(
        &self,
        directory: &str,
        sha: &str,
    ) -> Result<DetachedHead, CommandFailed> {
        if let Some(known) = self.detached_heads.lock().unwrap().get(sha) {
            return Ok(known.clone());
        }

        let (unpushed_commits, commit) = tokio::try_join!(
            count_commits_only_in(directory, sha, &[]),
            read_commit(directory, sha),
        )?;
        let head = DetachedHead {
            unpushed_commits,
            commit,
        };

        self.detached_heads
            .lock()
            .unwrap()
            .insert(sha.to_string(), head.clone());

        Ok(head)
    }
}

async fn read_repository_refs(
    location: &CheckoutLocation,
) -> Result<RepositoryRefs, CommandFailed> {
    let format = format!("--format={REF_FORMAT}");
    let mut args = vec!["for-each-ref", format.as_str()];

    args.extend(REF_PATTERNS);

    let mut refs = parse::parse_refs(&run_shared_git(location, &args).await?);
    let mut branches = std::mem::take(&mut refs.branches);
    let tips = branches.iter().map(|branch| branch.tip.clone()).collect();

    branches.truncate(LIST_LIMIT);

    Ok(RepositoryRefs {
        worktrees: OnceCell::new(),
        stashes: OnceCell::new(),
        detached_heads: Mutex::default(),
        tips,
        branches: read_branch_tips(location, branches, &refs).await?,
        refs,
    })
}

pub async fn read_git_status(location: &CheckoutLocation) -> Result<GitStatus, CommandFailed> {
    read_worktree_status(location, &OnceCell::new()).await
}

pub async fn read_worktree_status(
    location: &CheckoutLocation,
    repository: &OnceCell<RepositoryRefs>,
) -> Result<GitStatus, CommandFailed> {
    match read_status_from_git(location, repository).await {
        Ok(status) => Ok(status),
        Err(error) => Err(explain_failure(location, error).await),
    }
}

async fn read_status_from_git(
    location: &CheckoutLocation,
    repository: &OnceCell<RepositoryRefs>,
) -> Result<GitStatus, CommandFailed> {
    let files = {
        let location = location.clone();

        silent_drives::ask(&location.common_directory.clone(), move || {
            read_files_in_git(&location)
        })
        .await?
    };
    let (status_output, shared) = tokio::try_join!(
        run_git(
            &location.path,
            &[
                "status",
                "--porcelain=v2",
                "--branch",
                "--show-stash",
                "--untracked-files=normal",
                "-z"
            ]
        ),
        repository.get_or_try_init(|| read_repository_refs(location)),
    )?;
    let status = parse::parse_status(&status_output);
    let worktrees = if location.worktree == Worktree::Main && !files.never_linked {
        let records = shared
            .worktrees
            .get_or_try_init(|| list_worktrees(&location.path))
            .await?;

        check_links(records.clone(), &location.common_directory).await?
    } else {
        Vec::new()
    };
    let stashes = if status.stash_count > 0 {
        shared
            .stashes
            .get_or_try_init(|| read_stashes(&location.path))
            .await?
            .clone()
    } else {
        Vec::new()
    };
    let (head, last_commit) = match (status.head, &status.commit) {
        (Some(head), None) => (head, None),
        (Some(head), Some(sha)) => {
            let commit = match shared.tips.iter().find(|tip| tip.sha == *sha) {
                Some(tip) => tip.clone(),
                None => read_commit(&location.path, sha).await?,
            };

            (head, Some(commit))
        }
        (None, Some(sha)) => {
            let detached = shared.read_detached_head(&location.path, sha).await?;

            (
                Head::Detached {
                    unpushed_commits: detached.unpushed_commits,
                },
                Some(detached.commit),
            )
        }
        (None, None) => {
            return Err(CommandFailed {
                message: "The repository is damaged. Its current branch can't be read.".into(),
            });
        }
    };
    let RepositoryRefs {
        tips,
        branches,
        refs,
        ..
    } = shared;

    Ok(GitStatus {
        head,
        operation: files.operation,
        last_commit,
        changed: status.changed,
        untracked: status.untracked,
        stashes: Capped {
            items: stashes,
            total: status.stash_count,
        },
        branches: Capped {
            items: branches.clone(),
            total: tips.len() as Count,
        },
        default_branch: refs.default_ref.as_ref().map(|default_ref| {
            default_ref
                .strip_prefix("refs/remotes/origin/")
                .unwrap_or(default_ref)
                .to_string()
        }),
        deleted_branches: capped(refs.deleted.clone()),
        dropped_stashes: capped(refs.dropped_stashes.clone()),
        worktrees,
        last_fetched_at: files.last_fetched_at,
    })
}
