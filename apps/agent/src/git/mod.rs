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
    BranchTip, Capped, Commit, Count, DELETED_BRANCH_PREFIX, GitStatus, Head, LinkedWorktree,
    LocalBranch, Operation, Placement, RepositoryIdentity, Stash, Worktree, WorktreeState,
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

fn response<T>(result: Result<T, CommandFailed>) -> Result<Option<T>, Silent> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.unavailable => Err(Silent),
        Err(_) => Ok(None),
    }
}

async fn read_origin(directory: &str) -> Result<Option<String>, Silent> {
    response(run_git(directory, &["config", "--get", "remote.origin.url"]).await)
}

async fn identify(
    directory: &str,
    origin: Option<&str>,
) -> Result<Option<RepositoryIdentity>, Silent> {
    if let Some(identity) = origin.and_then(remote::remote_identity) {
        return Ok(Some(identity));
    }

    let sha = match response(run_git(directory, &["rev-list", "--max-parents=0", "HEAD"]).await)? {
        Some(roots) => roots.lines().min().map(str::to_owned),
        None => unborn_root(directory).await?,
    };
    Ok(sha.map(|sha| RepositoryIdentity::RootCommit { sha }))
}

async fn unborn_root(directory: &str) -> Result<Option<String>, Silent> {
    if response(run_git(directory, &["rev-parse", "--verify", "--quiet", "HEAD"]).await)?.is_some()
    {
        return Ok(None);
    }

    let deleted = format!("--glob={DELETED_BRANCH_PREFIX}*");
    for refs in ["--branches", &deleted] {
        let Some(roots) =
            response(run_git(directory, &["rev-list", "--max-parents=0", refs]).await)?
        else {
            return Ok(None);
        };
        if !roots.is_empty() {
            return Ok((roots.lines().count() == 1).then(|| roots.trim().to_owned()));
        }
    }
    Ok(None)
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
    discover_checkout(directory).await.ok().flatten()
}

pub async fn discover_checkout(directory: &str) -> Result<Option<CheckoutLocation>, Silent> {
    let Some(located) = response(
        run_git(
            directory,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--git-dir",
                "--git-common-dir",
            ],
        )
        .await,
    )?
    else {
        return Ok(None);
    };
    let mut lines = located.lines();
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
    let main_origin = read_origin(&main_path).await?;
    let Some(identity) = (match identify(&main_path, main_origin.as_deref()).await? {
        None if main_path != toplevel => {
            identify(&toplevel, read_origin(&toplevel).await?.as_deref()).await?
        }
        identity => identity,
    }) else {
        return Ok(None);
    };

    Ok(Some(CheckoutLocation {
        path: toplevel,
        identity,
        origin_url: main_origin.as_deref().and_then(remote::cloneable_url),
        worktree,
        directory_name: paths::basename(&main_path),
        // Discovery marks checkouts it finds in the Archive folder as archived.
        placement: Placement::Repositories,
        git_directory,
        common_directory,
    }))
}

fn is_commit_or_branch(head: &str) -> bool {
    let head = head.trim_end();

    head.starts_with("ref: refs/")
        || matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn check_loose_ref(common: &Path, name: &str) -> Result<(), Silent> {
    let path = Path::new(name);
    if path
        .components()
        .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        answered(std::fs::File::open(common.join("refs").join(path)))?;
    }
    Ok(())
}

fn unreadable_part(
    git_directory: &Path,
    common_directory: &Path,
) -> Result<Option<PathBuf>, Silent> {
    for directory in [git_directory, common_directory] {
        let head = directory.join("HEAD");
        let Some(value) =
            answered(std::fs::read_to_string(&head))?.filter(|head| is_commit_or_branch(head))
        else {
            return Ok(Some(head));
        };
        if let Some(name) = value.trim_end().strip_prefix("ref: refs/") {
            check_loose_ref(common_directory, name)?;
        }
    }
    for name in ["objects", "refs"] {
        let folder = common_directory.join(name);
        if answered(std::fs::read_dir(&folder))?.is_none() {
            return Ok(Some(folder));
        }
    }
    Ok(None)
}

struct GitDirectories {
    own: String,
    common: String,
}

fn find_damaged_git_directories(directory: &str) -> Result<Option<GitDirectories>, Silent> {
    let own = git_file_target(directory).unwrap_or_else(|| Path::new(directory).join(".git"));
    let Some(own) = answered(own.canonicalize())? else {
        return Ok(None);
    };
    let common = match answered(std::fs::read_to_string(own.join("commondir")))? {
        Some(target) => {
            let Some(common) = answered(own.join(target.trim_end()).canonicalize())? else {
                return Ok(None);
            };
            common
        }
        None => own.clone(),
    };
    if unreadable_part(&own, &common)?.is_none() {
        return Ok(None);
    }
    Ok(own
        .to_str()
        .zip(common.to_str())
        .map(|(own, common)| GitDirectories {
            own: own.into(),
            common: common.into(),
        }))
}

pub async fn locate_damaged_checkout(directory: &str) -> Result<Option<CheckoutLocation>, Silent> {
    let checkout = directory.to_string();
    let Some(GitDirectories { own, common }) =
        silent_drives::ask(directory, move || find_damaged_git_directories(&checkout)).await??
    else {
        return Ok(None);
    };
    let config = paths::join(&common, "config");
    let Some(origin) = response(
        run_git(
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
        .await,
    )?
    else {
        return Ok(None);
    };
    let main_path = if own == common {
        directory.to_string()
    } else {
        main_path_of(&common)
    };

    let Some(identity) = remote::remote_identity(&origin) else {
        return Ok(None);
    };
    Ok(Some(CheckoutLocation {
        path: directory.to_string(),
        identity,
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
    }))
}

fn unreadable_branch() -> CommandFailed {
    CommandFailed {
        unavailable: false,
        message: "The repository is damaged. Its current branch can't be read.".into(),
    }
}

async fn explain_failure(location: &CheckoutLocation, error: CommandFailed) -> CommandFailed {
    let git = PathBuf::from(&location.git_directory);
    let common = PathBuf::from(&location.common_directory);
    silent_drives::ask(&location.common_directory, move || {
        if let Some(part) = unreadable_part(&git, &common)? {
            return Ok(CommandFailed {
                unavailable: false,
                message: format!(
                    "The repository is damaged. {} is missing or can't be read.",
                    part.display()
                ),
            });
        }
        let mut current_broken = false;
        for name in error
            .message
            .lines()
            .filter_map(|line| line.strip_prefix("warning: ignoring broken ref refs/"))
        {
            check_loose_ref(&common, name)?;
            current_broken |= answered(std::fs::read_to_string(git.join("HEAD")))?
                .is_some_and(|head| head.trim_end() == format!("ref: refs/{name}"));
        }
        Ok(if current_broken {
            unreadable_branch()
        } else {
            error
        })
    })
    .await
    .flatten()
    .unwrap_or_else(CommandFailed::from)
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

pub fn read_operation(git_directory: &Path) -> Option<Operation> {
    OPERATION_MARKERS
        .iter()
        .find(|(marker, _)| std::fs::metadata(git_directory.join(marker)).is_ok())
        .map(|(_, operation)| *operation)
        .or_else(|| {
            let todo = std::fs::read(git_directory.join("sequencer/todo")).ok()?;
            if todo.starts_with(b"revert ") {
                Some(Operation::Revert)
            } else {
                Some(Operation::CherryPick)
            }
        })
}

struct FilesInGit {
    shallow: Option<Vec<u8>>,
    last_fetched_at: Option<Utc>,
    operation: Option<Operation>,
    worktree_owner: Option<String>,
}

fn read_files_in_git(location: &CheckoutLocation) -> Result<FilesInGit, Silent> {
    let common = Path::new(&location.common_directory);
    let worktree_owner = (location.worktree == Worktree::Main
        && !matches!(common.join("worktrees").try_exists(), Ok(false)))
    .then(|| location.common_directory.clone());
    let shallow = common.join("shallow");
    Ok(FilesInGit {
        shallow: if answered(std::fs::metadata(&shallow))?.is_some_and(|file| file.is_file()) {
            answered(std::fs::read(shallow))?
        } else {
            None
        },
        last_fetched_at: read_last_fetch(&location.common_directory),
        operation: read_operation(Path::new(&location.git_directory)),
        worktree_owner,
    })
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
    let output = run_git(
        directory,
        &["stash", "list", &limit, "--format=%H%x00%cI%x00%gs"],
    )
    .await?;

    Ok(output
        .split('\n')
        .filter(|line| !line.is_empty())
        .enumerate()
        .map(|(index, line)| {
            let mut fields = line.splitn(3, '\0');

            Stash {
                index: index as Count,
                sha: fields.next().map(String::from),
                created_at: fields.next().and_then(Utc::parse),
                message: fields.next().unwrap_or_default().to_string(),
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

#[derive(Clone, Default, PartialEq)]
struct CountBasis {
    remotes: String,
    shallow: Option<Vec<u8>>,
}

type LocalCommitCounts = HashMap<String, (CountBasis, HashMap<String, Count>)>;

static LOCAL_COMMITS: LazyLock<Mutex<LocalCommitCounts>> = LazyLock::new(Default::default);

async fn count_local_commits(
    location: &CheckoutLocation,
    basis: &CountBasis,
    sha: &str,
) -> Result<Count, CommandFailed> {
    {
        let mut cache = LOCAL_COMMITS.lock().unwrap();
        let entry = cache.entry(location.common_directory.clone()).or_default();

        if entry.0 != *basis {
            *entry = (basis.clone(), HashMap::new());
        }

        if let Some(count) = entry.1.get(sha) {
            return Ok(*count);
        }
    }

    if basis
        .remotes
        .lines()
        .filter_map(|line| line.split_once(' '))
        .any(|(_, tip)| tip == sha)
    {
        return Ok(0);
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
        .filter(|entry| entry.0 == *basis)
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
        unavailable: false,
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
    default_ref: Option<&str>,
    basis: &CountBasis,
) -> Result<Vec<LocalBranch>, CommandFailed> {
    let merged: HashSet<String> = match default_ref {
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
    let mut seen = HashSet::new();
    let tips: Vec<String> = branches
        .iter()
        .map(|branch| branch.tip.sha.clone())
        .filter(|sha| seen.insert(sha.clone()))
        .collect();
    let local_commits: HashMap<String, Count> = stream::iter(tips)
        .map(|sha| async move {
            count_local_commits(location, basis, &sha)
                .await
                .map(|count| (sha, count))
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

pub async fn registered_worktrees(
    directory: &str,
    common: &str,
) -> Result<Vec<WorktreeRecord>, CommandFailed> {
    let records = list_worktrees(directory).await?;
    broken_registration(common, records.len().saturating_sub(1)).await?;
    Ok(records)
}

async fn broken_registration(
    common: &str,
    expected: usize,
) -> Result<Option<PathBuf>, CommandFailed> {
    let folder = Path::new(common).join("worktrees");
    let problem = silent_drives::ask_in_steps(common, move |steps| {
        let entries = match std::fs::read_dir(&folder) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && expected == 0 => {
                return Ok(None);
            }
            result => answered(result)?,
        };
        let Some(entries) = entries else {
            return Ok(Some(folder));
        };
        let mut count = 0;
        let mut problem = None;
        for entry in entries {
            steps.advance();
            let Some(entry) = answered(entry)? else {
                problem = Some(folder.clone());
                continue;
            };
            if answered(entry.file_type())?.is_some_and(|kind| kind.is_file()) {
                continue;
            }
            let path = entry.path();
            if !answered(linked_git_file(&path))?.is_some_and(|file| file.ends_with(".git")) {
                problem = Some(path);
            }
            count += 1;
        }
        Ok::<_, Silent>(problem.or_else(|| (count != expected).then_some(folder)))
    })
    .await??;
    Ok(problem)
}

pub async fn registration_problem(
    common: &str,
    expected: usize,
) -> Result<Option<String>, CommandFailed> {
    let Some(path) = broken_registration(common, expected).await? else {
        return Ok(None);
    };
    let repair = match registered_path(common, &path).await {
        Some(worktree) => repair_command(&worktree),
        None => "git worktree repair <worktree-path>".to_string(),
    };
    Ok(Some(format!(
        "Check the worktree registration at {}. From the main checkout, run `{repair}` if you still use the worktree, or `git worktree prune` if you removed it.",
        path.display()
    )))
}

pub fn repair_command(worktree: &str) -> String {
    let survives_display = crate::client::clean(worktree) == worktree
        && !worktree.contains(['\n', '\r'])
        && !worktree.contains("  ");

    if survives_display {
        format!("git worktree repair '{}'", worktree.replace('\'', r"'\''"))
    } else {
        "git worktree repair <worktree-path>".into()
    }
}

async fn registered_path(common: &str, registration: &Path) -> Option<String> {
    let inventory = crate::checkout_disks::Inventory::load().await.ok()?;
    for (path, checkout) in inventory.saved_checkouts() {
        if checkout.common() != common || Path::new(path).join(".git") == Path::new(common) {
            continue;
        }
        let worktree = path.clone();
        let target = silent_drives::ask(path, move || {
            git_file_target(&worktree)?.canonicalize().ok()
        })
        .await
        .ok()
        .flatten();
        if target.as_deref() == Some(registration) {
            return Some(path.clone());
        }
    }
    None
}

pub fn git_file_target(worktree: &str) -> Option<PathBuf> {
    read_git_file_target(worktree).ok().flatten()
}

pub fn read_git_file_target(worktree: &str) -> Result<Option<PathBuf>, Silent> {
    let path = paths::join(worktree, ".git");

    if answered(std::fs::metadata(&path))?.is_none_or(|found| found.is_dir()) {
        return Ok(None);
    }

    let link = answered(std::fs::read_to_string(path))?;

    Ok(link
        .as_deref()
        .and_then(|text| text.trim_end_matches(['\r', '\n']).strip_prefix("gitdir: "))
        .map(|target| Path::new(worktree).join(target)))
}

pub fn linked_git_file(git_directory: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    let link = std::fs::read_to_string(git_directory.join("gitdir"))?;

    Ok(git_directory.join(link.trim_end_matches(['\r', '\n'])))
}

pub fn links_back(worktree: &str, common_directory: &str) -> bool {
    try_links_back(worktree, common_directory).unwrap_or(false)
}

pub fn try_links_back(worktree: &str, common_directory: &str) -> Result<bool, Silent> {
    let Some(target) = read_git_file_target(worktree)? else {
        return Ok(false);
    };
    let Some(target) = answered(target.canonicalize())? else {
        return Ok(false);
    };
    let Some(common) = answered(std::fs::canonicalize(common_directory))? else {
        return Ok(false);
    };
    Ok(target
        .parent()
        .is_some_and(|parent| parent.starts_with(common.join("worktrees"))))
}

/// The clone's linked worktrees, each with whether its folder is there and still linked.
pub async fn read_linked_worktrees(
    path: &str,
    common_directory: &str,
) -> Result<Vec<LinkedWorktree>, CommandFailed> {
    check_links(
        registered_worktrees(path, common_directory).await?,
        common_directory,
        LinkCheck::All,
    )
    .await
}

#[derive(Clone, Copy)]
enum LinkCheck {
    All,
    Reachable,
    Skip,
}

async fn check_links(
    records: Vec<WorktreeRecord>,
    common_directory: &str,
    check: LinkCheck,
) -> Result<Vec<LinkedWorktree>, CommandFailed> {
    stream::iter(records.into_iter().skip(1))
        .map(|record| async move {
            let common = common_directory.to_string();
            let name = paths::join(&record.path, ".git");
            let result = silent_drives::ask(&name, move || read_link(record, &common))
                .await
                .flatten();
            match (check, result) {
                (LinkCheck::Reachable, Err(_)) => None,
                (_, result) => Some(result.map_err(CommandFailed::from)),
            }
        })
        .buffered(silent_drives::PLACES_ASKED_AT_ONCE)
        .filter_map(std::future::ready)
        .try_collect()
        .await
}

fn read_link(record: WorktreeRecord, common_directory: &str) -> Result<LinkedWorktree, Silent> {
    let state = if record.prunable
        && matches!(std::fs::symlink_metadata(&record.path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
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
                unavailable: false,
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

pub fn capped<T>(mut items: Vec<T>) -> Capped<T> {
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
    shallow: Option<Vec<u8>>,
) -> Result<RepositoryRefs, CommandFailed> {
    let format = format!("--format={REF_FORMAT}");
    let mut args = vec!["for-each-ref", format.as_str()];

    args.extend(REF_PATTERNS);

    let mut refs = parse::parse_refs(&run_shared_git(location, &args).await?);
    let mut branches = std::mem::take(&mut refs.branches);
    let tips = branches.iter().map(|branch| branch.tip.clone()).collect();

    branches.truncate(LIST_LIMIT);

    let basis = CountBasis {
        remotes: refs.remote_refs.join("\n"),
        shallow,
    };
    Ok(RepositoryRefs {
        worktrees: OnceCell::new(),
        stashes: OnceCell::new(),
        detached_heads: Mutex::default(),
        tips,
        branches: read_branch_tips(location, branches, refs.default_ref.as_deref(), &basis).await?,
        refs,
    })
}

pub async fn read_git_status(location: &CheckoutLocation) -> Result<GitStatus, CommandFailed> {
    read_status(location, &OnceCell::new(), LinkCheck::All).await
}

pub async fn selected_status(location: &CheckoutLocation) -> Result<GitStatus, CommandFailed> {
    read_status(location, &OnceCell::new(), LinkCheck::Skip).await
}

pub async fn read_worktree_status(
    location: &CheckoutLocation,
    repository: &OnceCell<RepositoryRefs>,
) -> Result<GitStatus, CommandFailed> {
    let mut status = read_status(location, repository, LinkCheck::Reachable).await?;
    let root = Path::new(&location.path);
    let paths: Vec<_> = status
        .changed
        .items
        .iter()
        .map(|file| &file.path)
        .chain(&status.untracked.items)
        .filter(|path| !path.ends_with('/'))
        .map(|path| root.join(path))
        .collect();

    if !paths.is_empty() {
        status.last_edited_at = silent_drives::ask(&location.path, move || {
            paths
                .iter()
                .filter_map(|path| {
                    let file = std::fs::symlink_metadata(path).ok()?;
                    if file.is_dir() {
                        return None;
                    }
                    file.modified()
                        .ok()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()
                })
                .max()
                .map(|elapsed| Utc::from_millis(elapsed.as_millis() as i64))
        })
        .await
        .ok()
        .flatten();
    }
    Ok(status)
}

async fn read_status(
    location: &CheckoutLocation,
    repository: &OnceCell<RepositoryRefs>,
    check: LinkCheck,
) -> Result<GitStatus, CommandFailed> {
    match read_status_from_git(location, repository, check).await {
        Ok(status) => Ok(status),
        Err(error) if error.unavailable => Err(error),
        Err(error) => Err(explain_failure(location, error).await),
    }
}

async fn working_files(path: &str) -> Result<parse::ParsedStatus, CommandFailed> {
    let mut args = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain=v2",
        "--branch",
        "--show-stash",
        "--untracked-files=normal",
        "-z",
    ];
    let status = parse::parse_status(&run_git(path, &args).await?);
    let folders: HashSet<_> = status
        .untracked
        .items
        .iter()
        .filter_map(|path| path.strip_suffix('/'))
        .collect();
    if folders.is_empty() {
        return Ok(status);
    }
    args.extend(["--", "."]);
    for file in &status.changed.items {
        let original = file.original_path.as_ref().unwrap_or(&file.path);
        if matches!(file.staged, "D" | "R")
            && original
                .match_indices('/')
                .any(|(end, _)| folders.contains(&original[..end]))
        {
            args.push(original);
        }
    }
    if args.last() == Some(&".") {
        return Ok(status);
    }
    Ok(parse::parse_status(&run_git(path, &args).await?))
}

async fn read_status_from_git(
    location: &CheckoutLocation,
    repository: &OnceCell<RepositoryRefs>,
    check: LinkCheck,
) -> Result<GitStatus, CommandFailed> {
    let files = {
        let mut location = location.clone();
        if location.worktree == Worktree::Main {
            let directory = location.path.clone();
            let pointer = paths::join(&directory, ".git");
            let target = silent_drives::ask(&pointer, move || git_file_target(&directory)).await?;
            let common = target.map_or(pointer, |target| target.to_string_lossy().into_owned());
            location.git_directory.clone_from(&common);
            location.common_directory = common;
        }
        silent_drives::ask(&location.common_directory.clone(), move || {
            read_files_in_git(&location)
        })
        .await??
    };
    let (status, shared) = tokio::try_join!(
        working_files(&location.path),
        repository.get_or_try_init(|| read_repository_refs(location, files.shallow)),
    )?;
    let worktrees = if let Some(common) = &files.worktree_owner
        && !matches!(check, LinkCheck::Skip)
    {
        let records = shared
            .worktrees
            .get_or_try_init(|| registered_worktrees(&location.path, common))
            .await?;

        check_links(records.clone(), common, check).await?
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
    if (shared.refs.has_stash && stashes.is_empty())
        || stashes.len() != (status.stash_count as usize).min(STASH_LIMIT)
    {
        return Err(Silent.into());
    }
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
        (None, None) => return Err(unreadable_branch()),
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
        last_edited_at: None,
    })
}
