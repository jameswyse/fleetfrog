use std::collections::HashSet;
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::actions::detached::count_detached_commits;
use crate::cancel::Cancel;
use crate::checkout_disks::Mounts;
use crate::git::{self, CheckoutLocation};
use crate::output::ActionOutput;
use crate::paths;
use crate::process::{
    CommandFailed, GitAction, GitError, disk_usage, run_git, run_git_action, run_tool_bytes,
};
use crate::protocol::{
    Capped, CheckoutNames, Count, GitStatus, Head, Inspection, MissingWorktree, RemoteCheck,
    SizedPath, UnpushedBranch, WorktreeInspection, WorktreeNames, WorktreeState,
};
use crate::sha256_hex;
use crate::silent_drives::{ask, ask_in_steps};

const CACHE_NAMES: [&str; 26] = [
    "node_modules",
    ".pnpm",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".parcel-cache",
    ".vite",
    ".expo",
    "dist",
    "build",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    ".ubq",
    ".gradle",
    "coverage",
    ".nyc_output",
    "DerivedData",
    "Pods",
    ".dart_tool",
];

/// Build output with a name of its own, such as `.next-e2e` for a second Next.js build.
const CACHE_PREFIXES: [(&str, &str); 1] = [(".next-", ".next")];

pub fn cache_folder_name(name: &str) -> Option<&'static str> {
    CACHE_NAMES
        .into_iter()
        .find(|cache| *cache == name)
        .or_else(|| {
            CACHE_PREFIXES
                .iter()
                .find(|(prefix, _)| name.starts_with(prefix))
                .map(|(_, cache)| *cache)
        })
}

pub(crate) fn rebuildable_folder(
    name: &str,
    inside: impl Fn(&str) -> bool,
    beside: impl Fn(&str) -> bool,
) -> bool {
    match name {
        ".cache" => inside("CACHEDIR.TAG"),
        "venv" | ".venv" => inside("pyvenv.cfg"),
        "target" => inside(".rustc_info.json") || inside("CACHEDIR.TAG"),
        "build" | "dist" => [
            "package.json",
            "pyproject.toml",
            "build.gradle",
            "build.gradle.kts",
            "CMakeLists.txt",
        ]
        .into_iter()
        .any(beside),
        _ => cache_folder_name(name).is_some(),
    }
}

pub(crate) fn is_cache(entry: &str) -> bool {
    let Some(name) = Path::new(entry).file_name().and_then(OsStr::to_str) else {
        return false;
    };

    if entry.ends_with('/') {
        return cache_folder_name(name).is_some();
    }

    matches!(name, ".DS_Store" | ".eslintcache")
        || (!name.starts_with(".env") && name.ends_with(".tsbuildinfo"))
}

/// How many ignored entries the dashboard lists by name.
const IGNORED_LIST_LIMIT: usize = 100;
const REMOTE_TIMEOUT: Duration = Duration::from_secs(90);

pub struct IgnoredEntries {
    pub caches: Vec<String>,
    pub other: Vec<PathBuf>,
}

fn path_from_git(name: &[u8]) -> PathBuf {
    PathBuf::from(OsStr::from_bytes(name))
}

fn shown(paths: &[PathBuf]) -> Vec<String> {
    paths
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

fn ignored_in(status: &[u8]) -> IgnoredEntries {
    let mut ignored = IgnoredEntries {
        caches: Vec::new(),
        other: Vec::new(),
    };

    for entry in status
        .split(|byte| *byte == 0)
        .filter_map(|entry| entry.strip_prefix(b"!! "))
    {
        if let Ok(name) = std::str::from_utf8(entry)
            && is_cache(name)
        {
            ignored.caches.push(name.to_owned());
        } else {
            ignored.other.push(path_from_git(entry));
        }
    }

    ignored
}

/// Whether the inspection may fetch, which the owner allows with the `git` tier.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Fetch {
    Allowed,
    LocalOnly,
    NotAllowed,
}

pub(crate) async fn status_with_ignored(path: &str) -> Result<Vec<u8>, CommandFailed> {
    run_tool_bytes(
        "git",
        path,
        &[
            "status",
            "--porcelain",
            "--ignored=matching",
            "--untracked-files=all",
            "--ignore-submodules=none",
            "-z",
        ],
    )
    .await
}

async fn read_ignored(path: &str) -> Result<IgnoredEntries, CommandFailed> {
    let (status, hidden) = tokio::try_join!(
        status_with_ignored(path),
        tracked_files_hidden_from_status(path),
    )?;
    let mut ignored = ignored_in(&status);

    ignored.other.extend(hidden);
    Ok(ignored)
}

pub struct UncommittedFiles {
    pub has_changes: bool,
    pub not_stashed_digest: String,
}

pub async fn read_uncommitted_files(path: &str) -> Result<UncommittedFiles, CommandFailed> {
    let (status, left) = tokio::try_join!(
        run_tool_bytes(
            "git",
            path,
            &[
                "status",
                "--porcelain",
                "--ignored=matching",
                "--untracked-files=all",
                "-z",
            ],
        ),
        tracked_files_a_stash_leaves(path),
    )?;
    let mut not_stashed = ignored_in(&status).other;

    not_stashed.extend(left);

    Ok(UncommittedFiles {
        has_changes: status
            .split(|byte| *byte == 0)
            .any(|entry| !entry.is_empty() && !entry.starts_with(b"!! ")),
        not_stashed_digest: saved_files_snapshot(path, not_stashed).await.digest,
    })
}

pub(crate) async fn tracked_files_hidden_from_status(
    path: &str,
) -> Result<Vec<PathBuf>, CommandFailed> {
    tracked_files_tagged(path, |tag| tag == "S" || is_assumed_unchanged(tag)).await
}

pub async fn tracked_files_a_stash_loses(path: &str) -> Result<Vec<String>, CommandFailed> {
    let lost = tracked_files_tagged(path, |tag| tag != "s" && is_assumed_unchanged(tag)).await?;

    Ok(shown(&lost))
}

pub async fn untracked_files_a_stash_overwrites(path: &str) -> Result<Vec<String>, CommandFailed> {
    let replaced = run_tool_bytes(
        "git",
        path,
        &[
            "diff-index",
            "--raw",
            "--no-renames",
            "--diff-filter=DT",
            "-z",
            "HEAD",
        ],
    )
    .await?;
    let mut entries = replaced.split(|byte| *byte == 0);
    let mut removed = Vec::new();
    let mut lost = Vec::new();

    while let (Some(change), Some(name)) = (entries.next(), entries.next()) {
        let mut modes = change.split(|byte| *byte == b' ');
        let (before, after) = (modes.next(), modes.next());

        if before == Some(b":160000") {
            continue;
        }

        if after == Some(b"160000") {
            lost.push(path_from_git(name));
        } else {
            removed.push(path_from_git(name));
        }
    }

    let checkout = PathBuf::from(path);
    let in_the_way = ask(path, move || {
        removed
            .iter()
            .filter_map(|file| in_the_way_of(&checkout, file))
            .collect::<HashSet<_>>()
    })
    .await?;
    let mut arguments = vec!["--literal-pathspecs", "ls-files", "--others", "-z", "--"];
    let listed = arguments.len();

    for place in &in_the_way {
        match place.to_str() {
            Some(name) => arguments.push(name),
            None => lost.push(place.clone()),
        }
    }

    if arguments.len() > listed {
        let untracked = run_tool_bytes("git", path, &arguments).await?;
        lost.extend(
            untracked
                .split(|byte| *byte == 0)
                .filter(|name| !name.is_empty())
                .map(path_from_git),
        );
    }

    Ok(shown(&lost))
}

fn in_the_way_of(checkout: &Path, file: &Path) -> Option<PathBuf> {
    let is_folder = |place: &Path| {
        std::fs::symlink_metadata(checkout.join(place))
            .ok()
            .map(|found| found.is_dir())
    };
    let replaced_parent = file
        .ancestors()
        .skip(1)
        .find(|parent| is_folder(parent) == Some(false));

    replaced_parent
        .or_else(|| (is_folder(file) == Some(true)).then_some(file))
        .map(Path::to_path_buf)
}

async fn tracked_files_a_stash_leaves(path: &str) -> Result<Vec<PathBuf>, CommandFailed> {
    tracked_files_tagged(path, |tag| tag.eq_ignore_ascii_case("s")).await
}

fn is_assumed_unchanged(tag: &str) -> bool {
    tag.starts_with(|tag: char| tag.is_lowercase())
}

async fn tracked_files_tagged(
    path: &str,
    wanted: impl Fn(&str) -> bool,
) -> Result<Vec<PathBuf>, CommandFailed> {
    let tracked = run_tool_bytes("git", path, &["ls-files", "-v", "-z"]).await?;

    let mut files: Vec<PathBuf> = tracked
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let (tag, name) = entry.split_at_checked(2)?;
            let tag = std::str::from_utf8(tag).ok()?.trim_end();

            wanted(tag).then(|| path_from_git(name))
        })
        .collect();
    let folder = PathBuf::from(path);

    Ok(ask_in_steps(path, move |steps| {
        files.retain(|file| {
            steps.advance();
            !is_absent(&folder.join(file))
        });
        files
    })
    .await?)
}

fn is_absent(path: &Path) -> bool {
    use std::io::ErrorKind::{NotADirectory, NotFound};

    std::fs::symlink_metadata(path)
        .is_err_and(|error| matches!(error.kind(), NotFound | NotADirectory))
}

async fn changed_and_untracked_files(path: &str) -> Result<Vec<PathBuf>, CommandFailed> {
    let files = run_tool_bytes(
        "git",
        path,
        &[
            "ls-files",
            "--modified",
            "--others",
            "--exclude-standard",
            "-z",
        ],
    )
    .await?;

    Ok(files
        .split(|byte| *byte == 0)
        .filter(|name| !name.is_empty())
        .map(path_from_git)
        .collect())
}

pub async fn unsaved_files_digest(path: &str) -> Result<String, CommandFailed> {
    let (mut files, ignored) =
        tokio::try_join!(changed_and_untracked_files(path), read_ignored(path))?;

    files.extend(ignored.other);
    Ok(saved_files_snapshot(path, files).await.digest)
}

pub(crate) struct FileSnapshot {
    pub digest: String,
    pub complete: bool,
    files: Capped<SizedPath>,
}

pub(crate) async fn saved_files_snapshot(path: &str, files: Vec<PathBuf>) -> FileSnapshot {
    let root = PathBuf::from(path);

    tokio::task::spawn_blocking(move || digest_saved_files(&root, &files))
        .await
        .expect("reading file details doesn't panic")
}

fn digest_saved_files(root: &Path, files: &[PathBuf]) -> FileSnapshot {
    let mut remaining: Vec<PathBuf> = files.iter().map(|file| root.join(file)).collect();
    let mut saved = Vec::new();
    let mut entries = Vec::new();
    let mut complete = true;

    while let Some(path) = remaining.pop() {
        let relative = path.strip_prefix(root).expect("file under the checkout");
        let state = match std::fs::symlink_metadata(&path) {
            Ok(details) => {
                if details.is_dir() {
                    match std::fs::read_dir(&path) {
                        Ok(entries) => {
                            for entry in entries {
                                match entry {
                                    Ok(entry) => remaining.push(entry.path()),
                                    Err(_) => complete = false,
                                }
                            }
                        }
                        Err(_) => complete = false,
                    }
                } else {
                    entries.push(SizedPath {
                        path: relative.to_string_lossy().into_owned(),
                        size_bytes: details.size(),
                    });
                }
                format!(
                    "{} {} {} {} {} {} {}",
                    details.dev(),
                    details.ino(),
                    details.size(),
                    details.mtime(),
                    details.mtime_nsec(),
                    details.ctime(),
                    details.ctime_nsec()
                )
            }
            Err(error) => {
                complete = false;
                error.to_string()
            }
        };
        saved.push((relative.to_owned(), state));
    }

    saved.sort_unstable();

    let mut listing = Vec::new();

    for (path, state) in &saved {
        listing.extend_from_slice(path.as_os_str().as_bytes());
        listing.push(0);
        listing.extend_from_slice(state.as_bytes());
        listing.push(0);
    }

    entries.sort_unstable_by_key(|item| {
        let name = item.path.rsplit('/').next().unwrap_or_default();
        (
            !name.starts_with(".env"),
            std::cmp::Reverse(item.size_bytes),
        )
    });
    FileSnapshot {
        files: capped_ignored(entries),
        digest: sha256_hex(&listing),
        complete,
    }
}

pub fn cache_deletion_fingerprint(contents: &str, sizes: &[u64]) -> String {
    let sizes = serde_json::to_string(sizes).expect("sizes encode as JSON");
    format!("caches:{}", digest(&[contents, &sizes]))
}

fn digest(parts: &[&str]) -> String {
    sha256_hex(parts.join("\0").as_bytes())
}

async fn git_fingerprint(
    location: &CheckoutLocation,
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Result<String, CommandFailed> {
    let common = location.common_directory.clone();
    ask_in_steps(&location.common_directory, move |steps| {
        crate::silent_drives::answered(git::fingerprint::fingerprint_repository(&common, steps))
            .map(|_| ())
    })
    .await??;
    let path = location.path.as_str();
    let (head, refs, status) = tokio::join!(
        run_git(path, &["rev-parse", "--symbolic-full-name", "HEAD"]),
        run_git(path, &["for-each-ref", "--format=%(refname) %(objectname)"]),
        run_git(
            path,
            &["status", "--porcelain=v2", "--untracked-files=all", "-z"]
        ),
    );
    let head = head.unwrap_or_else(|_| "unborn".into());
    let refs: Vec<&str> = refs
        .as_deref()
        .map_err(Clone::clone)?
        .split('\n')
        .filter(|line| !line.starts_with("refs/remotes/"))
        .collect();
    let refs = refs.join("\n");
    let status = status?;
    let commit = run_git(path, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .await
        .unwrap_or_default();
    let registrations = run_git(path, &["worktree", "list", "--porcelain"]).await?;
    let links = serde_json::to_string(worktrees).expect("worktrees encode as JSON");
    Ok(digest(&[
        &head,
        &commit,
        &registrations,
        &links,
        &refs,
        &status,
    ]))
}

type RemoteRefLines = HashSet<String>;

/// Fetches every remote so the inspection compares against what they have now.
async fn check_remotes(
    location: &CheckoutLocation,
    fetch: Fetch,
    stop: &Cancel,
) -> Result<(RemoteCheck, RemoteRefLines), CommandFailed> {
    let names = run_git(&location.path, &["remote"]).await?;
    let names: Vec<&str> = names.lines().filter(|name| !name.is_empty()).collect();
    let mut refs = RemoteRefLines::new();

    if names.is_empty() {
        return Ok((RemoteCheck::NoRemote, refs));
    }

    if fetch != Fetch::Allowed {
        let message = if fetch == Fetch::LocalOnly {
            "This check only covers local files."
        } else {
            "“Perform Git actions” is turned off on this machine, so its remotes weren't fetched"
        };

        return Ok((
            RemoteCheck::Unreachable {
                message: message.into(),
            },
            refs,
        ));
    }

    let fetching = GitAction::quiet(
        &location.path,
        &[
            "fetch",
            "--all",
            "--prune",
            "--no-prune-tags",
            "--no-auto-maintenance",
        ],
    );

    if let Err(message) = reach_remote(fetching, stop).await {
        return Ok((RemoteCheck::Unreachable { message }, refs));
    }

    for name in names {
        match list_branches_tags_and_fetched_refs(&location.path, name, stop).await {
            Ok(listed) => refs.extend(listed),
            Err(message) => return Ok((RemoteCheck::Unreachable { message }, refs)),
        }
    }

    Ok((RemoteCheck::Fetched, refs))
}

async fn reach_remote(action: GitAction<'_>, stop: &Cancel) -> Result<(), String> {
    // Stopping Git through its signal, rather than dropping it, stops SSH too and lets Git remove
    // its lock files.
    let cancel = stop.child();
    let reaching = run_git_action(action, &cancel);

    tokio::pin!(reaching);

    let reached = tokio::select! {
        reached = &mut reaching => reached,
        () = tokio::time::sleep(REMOTE_TIMEOUT) => {
            cancel.cancel();
            let _ = reaching.await;

            return Err("Fetching took too long.".into());
        }
    };

    reached.map_err(|error| match error {
        GitError::Failed(message) => message,
        GitError::Interrupted => "Fetching was stopped.".into(),
    })
}

async fn list_branches_tags_and_fetched_refs(
    path: &str,
    remote: &str,
    stop: &Cancel,
) -> Result<RemoteRefLines, String> {
    let setting = format!("remote.{remote}.fetch");
    let refspecs = run_git(path, &["config", "--get-all", &setting])
        .await
        .unwrap_or_default();
    let others: Vec<&str> = refspecs
        .lines()
        .filter_map(|refspec| refspec.trim_start_matches('+').split(':').next())
        .filter(|source| source.starts_with("refs/"))
        .filter(|source| !source.starts_with("refs/heads/") && !source.starts_with("refs/tags/"))
        .collect();
    let args = if others.is_empty() {
        vec!["ls-remote", "--heads", "--tags", "--", remote]
    } else {
        [
            vec!["ls-remote", "--", remote, "refs/heads/*", "refs/tags/*"],
            others,
        ]
        .concat()
    };
    let output = ActionOutput::capturing();

    reach_remote(GitAction::new(path, &args, &output), stop).await?;

    // Only lines in `ls-remote`'s own format count, so a warning on stderr is never a ref.
    Ok(output
        .captured()
        .lines()
        .filter(|line| {
            line.split_once('\t').is_some_and(|(id, name)| {
                (40..=64).contains(&id.len())
                    && id
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
                    && name.starts_with("refs/")
            })
        })
        .map(String::from)
        .collect())
}

async fn list_commits_on_no_remote(
    path: &str,
    options: &[&str],
    remote: &RemoteCheck,
    remote_refs: &RemoteRefLines,
    stop: &Cancel,
) -> Result<String, GitError> {
    let excluded: &[&str] = match remote {
        RemoteCheck::Fetched => &["--stdin"],
        RemoteCheck::NoRemote => &[],
        RemoteCheck::Unreachable { .. } => &["--not", "--remotes"],
    };
    let args = [&["rev-list", "--ignore-missing"], options, excluded].concat();
    let on_remotes: HashSet<&str> = remote_refs
        .iter()
        .filter_map(|line| line.split('\t').next())
        .collect();
    let output = ActionOutput::capturing();
    let listing = GitAction {
        input: Some(on_remotes.iter().map(|id| format!("^{id}\n")).collect()),
        environment: &[("GIT_NO_LAZY_FETCH", "1")],
        ..GitAction::new(path, &args, &output)
    };

    run_git_action(listing, stop).await?;
    Ok(output.captured())
}

async fn read_unpushed_tags(
    location: &CheckoutLocation,
    remote_refs: &RemoteRefLines,
) -> Result<Vec<String>, CommandFailed> {
    let tags = run_git(
        &location.path,
        &[
            "for-each-ref",
            "--format=%(objectname)%09%(refname)",
            "refs/tags",
        ],
    )
    .await?;

    Ok(tags
        .lines()
        .filter(|tag| !remote_refs.contains(*tag))
        .map(String::from)
        .collect())
}

async fn read_commits_under_stashes(path: &str) -> Result<Vec<String>, CommandFailed> {
    let (kept, trashed) = tokio::try_join!(
        run_git(path, &["stash", "list", "--format=%H^1"]),
        run_git(
            path,
            &[
                "for-each-ref",
                "--format=%(objectname)^1",
                "refs/fleetfrog/stashes",
            ],
        )
    )?;

    Ok(kept
        .lines()
        .chain(trashed.lines())
        .map(String::from)
        .collect())
}

async fn read_branch_commits(path: &str) -> Result<Vec<(String, String)>, CommandFailed> {
    let branches = run_git(
        path,
        &[
            "for-each-ref",
            "--format=%(objectname)%09%(refname:lstrip=2)",
            "refs/heads",
        ],
    )
    .await?;

    Ok(branches
        .lines()
        .filter_map(|branch| branch.split_once('\t'))
        .map(|(sha, name)| (sha.to_string(), name.to_string()))
        .collect())
}

/// Submodules whose Git directories are inside the checkout, holding work of their own.
async fn count_submodules(location: &CheckoutLocation) -> Result<Count, CommandFailed> {
    let modules = paths::join(&location.common_directory, "modules");

    ask(
        &location.common_directory,
        move || match std::fs::read_dir(modules) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
            entries => entries?.try_fold(0, |count, entry| entry.map(|_| count + 1)),
        },
    )
    .await?
    .map_err(|error: std::io::Error| CommandFailed {
        unavailable: false,
        message: format!("Couldn't check this checkout's submodules. {error}"),
    })
}

/// Each path with its size, largest first.
pub fn sized(paths: &[String], sizes: &[u64]) -> Vec<SizedPath> {
    let mut sized: Vec<SizedPath> = paths
        .iter()
        .enumerate()
        .map(|(index, path)| SizedPath {
            path: path.clone(),
            size_bytes: sizes.get(index).copied().unwrap_or(0),
        })
        .collect();

    sized.sort_by_key(|entry| std::cmp::Reverse(entry.size_bytes));
    sized
}

fn capped_ignored(mut items: Vec<SizedPath>) -> Capped<SizedPath> {
    let total = items.len() as Count;

    items.truncate(IGNORED_LIST_LIMIT);
    Capped { items, total }
}

pub async fn repository_paths(path: &str) -> Result<Vec<PathBuf>, CommandFailed> {
    let markers = crate::process::run_tool_bytes(
        "find",
        "/",
        &[
            "-H", path, "-iname", ".git", "-prune", "-print0", "-o", "-name", "HEAD", "-type", "f",
            "-print0",
        ],
    )
    .await?;

    Ok(ask_in_steps(path, move |steps| {
        markers
            .split(|byte| *byte == 0)
            .filter_map(|marker| {
                let marker = Path::new(std::ffi::OsStr::from_bytes(marker));
                let folder = marker.parent()?;

                steps.advance();

                if marker.ends_with("HEAD")
                    && (!folder.join("objects").is_dir() || !folder.join("refs").is_dir())
                {
                    return None;
                }

                Some(folder.to_path_buf())
            })
            .collect()
    })
    .await?)
}

pub async fn nested_repository(path: &str) -> Result<Option<PathBuf>, CommandFailed> {
    Ok(repository_paths(path)
        .await?
        .into_iter()
        .find(|root| root != Path::new(path)))
}

async fn checkout_repositories(
    path: &str,
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Result<Vec<PathBuf>, CommandFailed> {
    let mut nested = repository_paths(path).await?;
    nested.retain(|root| root != Path::new(path));
    for tree in worktrees
        .iter()
        .filter(|tree| tree.state == WorktreeState::Present)
    {
        if !nested.is_empty() {
            break;
        }
        if let Some(inner) = nested_repository(&tree.path).await? {
            nested.push(inner);
        }
    }
    Ok(nested)
}

pub fn nested_repository_problem(path: impl AsRef<Path>) -> String {
    let path = path.as_ref().display();
    format!(
        "This folder contains a nested repository at {path}. Move the repository out before deleting the folder or emptying the trash."
    )
}

pub fn unavailable_worktree(
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Option<&crate::protocol::LinkedWorktree> {
    worktrees.iter().find(|tree| {
        tree.state != WorktreeState::Present
            && !std::path::Path::new(&tree.path).join(".git").is_dir()
            && !git::git_file_target(&tree.path).is_some_and(|target| target.is_dir())
    })
}

pub fn unavailable_worktree_problem(
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Option<String> {
    let tree = unavailable_worktree(worktrees)?;
    Some(format!(
        "The worktree at {} may still need this checkout's Git data. Reconnect its drive or check its Git registration before deleting the checkout or emptying the trash.",
        tree.path
    ))
}

async fn mount_problem(
    location: &CheckoutLocation,
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Option<String> {
    let present = worktrees
        .iter()
        .filter(|tree| tree.state == WorktreeState::Present)
        .map(|tree| &tree.path);

    for folder in std::iter::once(&location.path).chain(present) {
        if let Err(problem) = Mounts::refuse_under(folder).await {
            return Some(problem);
        }
    }

    None
}

pub struct CheckoutContents {
    pub fingerprint: String,
    pub ignored: IgnoredEntries,
    pub deletion_problem: Option<String>,
}

pub async fn checkout_contents(
    location: &CheckoutLocation,
    worktrees: &[crate::protocol::LinkedWorktree],
) -> Result<CheckoutContents, CommandFailed> {
    let registration_problem = if location.worktree == crate::protocol::Worktree::Main {
        git::registration_problem(&location.common_directory, worktrees.len()).await?
    } else {
        None
    };
    git::check_broken_worktrees(&location.path, worktrees)?;
    let git = git_fingerprint(location, worktrees).await?;
    let mut ignored = read_ignored(&location.path).await?;
    let deletion_problem = match checkout_repositories(&location.path, worktrees).await {
        Ok(nested) => {
            ignored.caches.retain(|cache| {
                let folder = paths::resolve(&location.path, cache);
                if nested.iter().any(|root| root.starts_with(&folder)) {
                    ignored.other.push(PathBuf::from(cache));
                    return false;
                }
                true
            });
            nested
                .first()
                .map(nested_repository_problem)
                .or_else(|| unavailable_worktree_problem(worktrees))
        }
        Err(error) => {
            ignored
                .other
                .extend(ignored.caches.drain(..).map(PathBuf::from));
            Some(format!(
                "You can move this checkout to the trash. Before deleting it, check folder permissions and try again. FleetFrog couldn't check every folder for nested repositories. {}",
                error.message
            ))
        }
    };
    let other = shown(&ignored.other);
    let mut parts = vec![git.as_str()];
    parts.extend(other.iter().map(String::as_str));
    parts.push("");
    parts.extend(ignored.caches.iter().map(String::as_str));
    Ok(CheckoutContents {
        fingerprint: digest(&parts),
        ignored,
        deletion_problem: registration_problem
            .or(mount_problem(location, worktrees).await)
            .or(deletion_problem),
    })
}

fn checkout_names(
    status: &GitStatus,
    unpushed_tags: &[String],
    commits: Count,
    commits_on_no_branch: Vec<String>,
) -> CheckoutNames {
    CheckoutNames {
        commits,
        changed: status.changed.map(|file| file.path.clone()),
        untracked: status.untracked.clone(),
        stashes: status.stashes.map(|stash| stash.message.clone()),
        unpushed_tags: git::capped(
            unpushed_tags
                .iter()
                .filter_map(|tag| tag.split_once("\trefs/tags/"))
                .map(|(_, name)| name.to_string())
                .collect(),
        ),
        commits_on_no_branch: git::capped(commits_on_no_branch),
        deleted_branches: status.deleted_branches.map(|branch| branch.name.clone()),
        dropped_stashes: status.dropped_stashes.map(|stash| stash.message.clone()),
    }
}

/// Finds what deleting the checkout would lose. It fetches every remote first, when allowed, so
/// commits count as safe only if a remote has them now.
///
/// `stop` stops its Git commands early, such as when the session ends.
pub async fn inspect_checkout(
    location: &CheckoutLocation,
    fetch: Fetch,
    stop: &Cancel,
) -> Result<Inspection, GitError> {
    let (remote, remote_refs) = check_remotes(location, fetch, stop).await?;
    let status = git::read_git_status(location).await?;
    let list_unpushed = async |options: &[&str]| {
        list_commits_on_no_remote(&location.path, options, &remote, &remote_refs, stop).await
    };
    let count_unpushed = async |tips: &[&str]| {
        list_unpushed(&[&["--count"], tips].concat())
            .await?
            .lines()
            .find_map(|line| line.parse::<Count>().ok())
            .ok_or_else(|| GitError::Failed("Git could not count the unpushed commits.".into()))
    };
    // Every ref counts, including notes and the trash's, and HEAD too, since a detached HEAD can
    // hold commits no branch has. Stashes are counted on their own.
    let mut tips = vec!["--exclude=refs/stash", "--all"];

    if !matches!(status.head, Head::Unborn { .. }) {
        tips.push("HEAD");
    }

    let unpushed_commits = count_unpushed(&tips).await?;
    let under_stashes = read_commits_under_stashes(&location.path).await?;
    let mut outside_trash = vec!["--exclude=refs/fleetfrog/*"];

    outside_trash.extend(&tips);
    outside_trash.extend(under_stashes.iter().map(String::as_str));

    let named_commits = count_unpushed(&outside_trash).await?;
    let mut unpushed_branches = Vec::new();
    let mut commits_on_no_branch = Vec::new();

    if named_commits > 0 {
        for (sha, name) in read_branch_commits(&location.path).await? {
            let commits = count_unpushed(&[&sha]).await?;

            if commits > 0 {
                unpushed_branches.push(UnpushedBranch { name, commits });
            }
        }

        let on_no_branch = [
            &["--format=%x09%h %s"],
            outside_trash.as_slice(),
            &["--not", "--branches", "--not"],
        ]
        .concat();

        commits_on_no_branch = list_unpushed(&on_no_branch)
            .await?
            .lines()
            .filter_map(|line| line.strip_prefix('\t'))
            .map(String::from)
            .collect();
    }

    let unpushed_tags = match remote {
        RemoteCheck::Unreachable { .. } => Vec::new(),
        RemoteCheck::Fetched | RemoteCheck::NoRemote => {
            read_unpushed_tags(location, &remote_refs).await?
        }
    };
    let CheckoutContents {
        fingerprint,
        ignored,
        deletion_problem,
    } = checkout_contents(location, &status.worktrees).await?;
    let unsaved = unsaved_files_digest(&location.path).await?;
    let names = checkout_names(&status, &unpushed_tags, named_commits, commits_on_no_branch);
    let submodules = count_submodules(location).await?;
    let on_no_remote = digest(&[
        &(remote == RemoteCheck::Fetched).to_string(),
        &unpushed_commits.to_string(),
        &list_unpushed(&tips).await?,
        &unpushed_tags.join("\n"),
        &serde_json::to_string(&(&names, &unpushed_branches, &status.operation, submodules))
            .expect("findings encode as JSON"),
    ]);
    let parent = paths::dirname(&location.path);
    let name = [paths::basename(&location.path)];
    let other = shown(&ignored.other);
    let (total, cache_sizes, other_sizes) = tokio::join!(
        disk_usage(&parent, &name),
        disk_usage(&location.path, &ignored.caches),
        disk_usage(&location.path, &other)
    );
    let other = sized(&other, &other_sizes);
    Ok(Inspection {
        fingerprint: format!("{fingerprint}.{unsaved}.{on_no_remote}"),
        cache_deletion_fingerprint: cache_deletion_fingerprint(&fingerprint, &cache_sizes),
        size_bytes: total.first().copied().unwrap_or(0),
        remote,
        unpushed_branches,
        unpushed_commits,
        unpushed_tags: unpushed_tags.len() as Count,
        operation: status.operation,
        submodules,
        stashes: status.stashes.total,
        changed_files: status.changed.total,
        untracked_files: status.untracked.total,
        ignored: capped_ignored(other),
        caches: sized(&ignored.caches, &cache_sizes),
        linked_worktrees: git::count_linked_worktrees(&status.worktrees, WorktreeState::Present),
        broken_worktrees: git::count_linked_worktrees(&status.worktrees, WorktreeState::Broken),
        deletion_problem,
        borrowing_clones: None,
        names,
    })
}

/// Changed and untracked paths from `git status --porcelain -z`, each listed once.
fn status_names(listing: &str) -> WorktreeNames {
    let mut entries = listing.split('\0').filter(|entry| !entry.is_empty());
    let (mut changed, mut untracked) = (Vec::new(), Vec::new());

    while let Some((states, path)) = entries.next().and_then(|entry| entry.split_at_checked(3)) {
        if states == "?? " {
            untracked.push(path.to_string());
            continue;
        }

        changed.push(path.to_string());

        // A rename or copy is followed by its old path, which isn't a change of its own.
        if states.contains(['R', 'C']) {
            entries.next();
        }
    }

    WorktreeNames {
        changed: git::capped(changed),
        untracked: git::capped(untracked),
    }
}

pub async fn inspect_worktree(
    path: &str,
    common_directory: &str,
    worktree: &str,
    stop: &Cancel,
) -> Result<Option<WorktreeInspection>, GitError> {
    let trees = git::read_linked_worktrees(path, common_directory).await?;
    let Some(found) = trees.iter().find(|listed| listed.path == worktree) else {
        return Ok(None);
    };
    let Some(record) = git::list_worktrees(path)
        .await?
        .into_iter()
        .find(|listed| listed.path == worktree)
    else {
        return Ok(None);
    };
    let locked = record.locked;
    let locked_text = locked
        .as_ref()
        .map(|reason| format!("locked {reason}"))
        .unwrap_or_default();

    if found.state == WorktreeState::Missing {
        let unreadable = || {
            GitError::Failed("Git could not read HEAD for the missing worktree. Restore its Git metadata before removing it.".into())
        };
        let unreachable_commits = match record.sha.as_deref() {
            Some(sha) => count_detached_commits(path, sha)
                .await
                .map_err(|_| unreadable())?,
            None if record.branch.is_some() => 0,
            None => return Err(unreadable()),
        };
        return Ok(Some(WorktreeInspection {
            ignored_stamp: None,
            fingerprint: digest(&[
                "missing",
                &locked_text,
                record.sha.as_deref().unwrap_or_default(),
                record.branch.as_deref().unwrap_or_default(),
            ]),
            sha: record.sha,
            path: worktree.to_string(),
            missing: Some(MissingWorktree {
                parent_missing: std::fs::symlink_metadata(paths::dirname(worktree)).is_err(),
            }),
            branch: record.branch,
            locked,
            changed_files: 0,
            untracked_files: 0,
            unreachable_commits,
            nested_repository: None,
            ignored: Capped {
                items: Vec::new(),
                total: 0,
            },
            caches: Vec::new(),
            names: status_names(""),
        }));
    }

    if found.state == WorktreeState::Broken {
        if git::git_file_target(worktree).is_none() {
            return Err(GitError::Failed(
                "Git no longer recognises this worktree. Check its .git file before removing it."
                    .into(),
            ));
        }
        let current = run_git(
            worktree,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await.map_err(|_| GitError::Failed("Git couldn't verify which repository owns this worktree. Check its .git file and repair the link from the owning repository first.".into()))?;
        if current.trim_end_matches(['\r', '\n']) != common_directory {
            return Err(GitError::Failed("This worktree path now belongs to another repository. Refresh the fleet before removing it.".into()));
        }
        if git::count_linked_worktrees(&trees, WorktreeState::Broken) > 1 {
            return Err(GitError::Failed("Git would also repair other broken worktrees. Check their ownership and repair the links manually.".into()));
        }
        run_git_action(
            GitAction::quiet(path, &["worktree", "repair", worktree]),
            stop,
        )
        .await?;
    }

    Mounts::refuse_under(worktree)
        .await
        .map_err(GitError::Failed)?;

    let (head, commit, status) = tokio::join!(
        run_git(worktree, &["rev-parse", "--symbolic-full-name", "HEAD"]),
        run_git(worktree, &["rev-parse", "--verify", "--quiet", "HEAD"]),
        run_git(
            worktree,
            &["status", "--porcelain", "--untracked-files=all", "-z"]
        ),
    );
    let (head, commit, status) = (head?, commit.unwrap_or_default(), status?);
    let ignored = read_ignored(worktree).await?;
    let not_stashed = shown(&ignored.other);
    let saved_files = saved_files_snapshot(worktree, ignored.other).await;
    if !saved_files.complete {
        return Err(GitError::Failed(
            "Couldn't check all ignored files. Check permissions and review the worktree again."
                .into(),
        ));
    }
    let cache_sizes = disk_usage(worktree, &ignored.caches).await;
    let mut parts = vec![
        head.as_str(),
        commit.as_str(),
        status.as_str(),
        locked_text.as_str(),
        saved_files.digest.as_str(),
    ];

    parts.extend(not_stashed.iter().map(String::as_str));
    parts.push("");
    parts.extend(ignored.caches.iter().map(String::as_str));

    let names = status_names(&status);
    let branch = head.trim().strip_prefix("refs/heads/").map(String::from);
    let unreachable_commits = if branch.is_none() {
        count_detached_commits(worktree, commit.trim()).await?
    } else {
        0
    };

    Ok(Some(WorktreeInspection {
        ignored_stamp: (!not_stashed.is_empty()).then_some(saved_files.digest.clone()),
        fingerprint: digest(&parts),
        path: worktree.to_string(),
        missing: None,
        branch,
        sha: (!commit.trim().is_empty()).then(|| commit.trim().to_string()),
        locked,
        changed_files: names.changed.total,
        untracked_files: names.untracked.total,
        unreachable_commits,
        nested_repository: match trees.iter().find(|tree| {
            tree.state == WorktreeState::Broken
                && tree.path != worktree
                && paths::is_within(&tree.path, worktree)
        }) {
            Some(broken) => Some(broken.path.clone()),
            None => nested_repository(worktree)
                .await?
                .map(|path| path.display().to_string()),
        },
        ignored: saved_files.files,
        caches: sized(&ignored.caches, &cache_sizes),
        names,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_caches() {
        assert!(is_cache("node_modules/"));
        assert!(is_cache("packages/web/.next-e2e/"));
        assert!(is_cache("tsconfig.tsbuildinfo"));
        assert!(is_cache("apps/hub/.ubq/"));
        assert!(is_cache("sub/.eslintcache"));
        assert!(is_cache("sub/__pycache__/"));
        assert!(!is_cache("sub/module.pyc"));
        assert!(!is_cache("sub/a.tsbuildinfo/"));
        assert!(!is_cache(".DS_Store/"));
        assert!(!is_cache(".env"));
        assert!(!is_cache("sub/.env.tsbuildinfo"));
    }

    #[test]
    fn names_status_entries_once() {
        let names = status_names(" M a\0R  new\0old\0?? u\0?? v\0");

        assert_eq!(names.changed.items, ["a", "new"]);
        assert_eq!(names.untracked.items, ["u", "v"]);
        assert_eq!((names.changed.total, names.untracked.total), (2, 2));
    }
}
