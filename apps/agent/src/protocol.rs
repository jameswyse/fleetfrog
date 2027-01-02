//! The agent's side of `@fleetfrog/protocol`, as the JSON the hub encodes and decodes. Field names,
//! tags and optional fields follow the Effect schemas in `packages/protocol/src`, which own them.

use serde::{Deserialize, Deserializer, Serialize};

pub use crate::core_protocol::*;
use crate::time::Utc;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Tier {
    Repositories,
    Git,
    Cleanup,
    Update,
    Sessions,
    Containers,
    #[serde(rename = "container-control")]
    ContainerControl,
    #[serde(rename = "container-cleanup")]
    ContainerCleanup,
    Send,
    Receive,
    Management,
    #[serde(rename = "t3-projects")]
    T3Projects,
    Skills,
    #[serde(rename = "library-folders")]
    LibraryFolders,
}

impl Tier {
    pub const ALL: [Tier; 14] = [
        Tier::Repositories,
        Tier::Git,
        Tier::Cleanup,
        Tier::Update,
        Tier::Sessions,
        Tier::Containers,
        Tier::ContainerControl,
        Tier::ContainerCleanup,
        Tier::Send,
        Tier::Receive,
        Tier::Management,
        Tier::T3Projects,
        Tier::Skills,
        Tier::LibraryFolders,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Tier::Repositories => "repositories",
            Tier::Git => "git",
            Tier::Cleanup => "cleanup",
            Tier::Update => "update",
            Tier::Sessions => "sessions",
            Tier::Containers => "containers",
            Tier::ContainerControl => "container-control",
            Tier::ContainerCleanup => "container-cleanup",
            Tier::Send => "send",
            Tier::Receive => "receive",
            Tier::Management => "management",
            Tier::T3Projects => "t3-projects",
            Tier::Skills => "skills",
            Tier::LibraryFolders => "library-folders",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Tier::Repositories => "Show repos",
            Tier::Git => "Perform Git actions",
            Tier::Cleanup => "Clean up repos and package caches",
            Tier::Update => "Let the hub update FleetFrog",
            Tier::Sessions => "Share AI coding sessions",
            Tier::Containers => "Show containers",
            Tier::ContainerControl => "Control containers",
            Tier::ContainerCleanup => "Clean up containers",
            Tier::Send => "Send files",
            Tier::Receive => "Receive files",
            Tier::Management => "Manage permissions from the dashboard",
            Tier::T3Projects => "Sync projects to T3 Code",
            Tier::Skills => "Install skills and instructions",
            Tier::LibraryFolders => "Show folders in the Library",
        }
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn explanation(self) -> &'static str {
        match self {
            Tier::Repositories => {
                "Report Git repos and their status to the hub, and the names and sizes of large files and folders. If you've already allowed Git actions or cleaning up repos and package caches, those work again too."
            }
            Tier::Git => {
                "Fetch, pull, clone, switch branches and stash changes. These actions can change working files."
            }
            Tier::Cleanup => {
                "Archive repos, delete repos, branches, stashes and worktrees, discard changes and clear build files and package caches when you or an agent asks. Repos go to the Trash unless you choose otherwise. Worktrees, build files and caches don't."
            }
            Tier::Update => {
                "The hub can install signed updates and restart the agent. It does this by itself only if automatic updates are on."
            }
            Tier::Sessions => {
                "Send past and future sessions from enabled coding agents and their plan limits to the hub."
            }
            Tier::Containers => {
                "Report container names, images, ports and status to the hub. If you've already allowed controlling or cleaning up containers, that works again too."
            }
            Tier::ContainerControl => {
                "Read logs, start, stop or restart containers and replace services. Replacing a container can permanently delete files stored inside it."
            }
            Tier::ContainerCleanup => {
                "Delete stopped containers and unused images, networks and volumes when you or an agent asks. They don't go to the Trash, so a deleted volume's data is gone for good."
            }
            Tier::Send => "Send files from the folders you choose to your other linked machines.",
            Tier::Receive => {
                "Let your other linked machines write or replace files in the folders you choose."
            }
            Tier::Management => {
                "Hub admins can change these permissions, including allowing repo and container clean-up. They can also see and change excluded and shared folders, and choose the folders shown in the Library."
            }
            Tier::T3Projects => {
                "Create, rename, combine and archive T3 Code projects to match FleetFrog when you ask. Threads and files are kept. The hub chooses each project's folders, and T3 Code's agents can read and change all of them."
            }
            Tier::Skills => {
                "Keep the skills, AGENTS.md and CLAUDE.md you publish in FleetFrog up to date on the machine. Coding agents follow them and can run the scripts inside them."
            }
            Tier::LibraryFolders => {
                "Let hub admins and their agents read the files in the folders you choose. Hidden files, keys and build folders are left out, and nothing on the machine changes."
            }
        }
    }

    /// Whether the tier is allowed on a machine whose owner hasn't decided. The agent records this
    /// in the policy the first time it meets the tier, so changing a default later leaves existing
    /// machines as they were.
    pub fn allowed_by_default(self) -> bool {
        match self {
            Tier::Repositories | Tier::Git | Tier::Cleanup | Tier::Update | Tier::Sessions => true,
            Tier::Containers
            | Tier::ContainerControl
            | Tier::ContainerCleanup
            | Tier::Send
            | Tier::Receive
            | Tier::Management
            | Tier::T3Projects
            | Tier::Skills
            | Tier::LibraryFolders => false,
        }
    }

    pub fn parse(text: &str) -> Option<Tier> {
        Tier::ALL.into_iter().find(|tier| tier.as_str() == text)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct BranchAtCommit {
    pub name: String,
    pub sha: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct StashAtCommit {
    pub index: Count,
    pub sha: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum TrashTarget {
    Branch { path: String, r#ref: String },
    Stash { path: String, r#ref: String },
    Checkout { id: String },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum ActionRequest {
    Fetch {
        path: String,
    },
    Pull {
        path: String,
        repository_key: String,
    },
    FastForward {
        path: String,
        repository_key: String,
        branch: BranchAtCommit,
        upstream: String,
    },
    Clone {
        url: String,
        destination: String,
    },
    Switch {
        path: String,
        branch: String,
        stash_changes: bool,
        discard_changes: bool,
    },
    Stash {
        path: String,
    },
    Discard {
        path: String,
    },
    DeleteBranches {
        path: String,
        branches: Vec<BranchAtCommit>,
    },
    RemoveWorktree {
        path: String,
        worktree: String,
        #[serde(deserialize_with = "Option::deserialize")]
        delete_branch: Option<BranchAtCommit>,
        fingerprint: String,
        discard_changes: bool,
    },
    DropStashes {
        path: String,
        stashes: Vec<StashAtCommit>,
    },
    ShareArchive {
        path: String,
        fingerprint: String,
    },
    DeleteArchive {
        record: Box<crate::actions::shared::Record>,
    },
    RestoreArchive {
        path: String,
        record: Box<crate::actions::shared::Record>,
    },
    Archive {
        path: String,
    },
    Unarchive {
        path: String,
    },
    ClearRebuildable {
        path: String,
        folders: Vec<BuildFolder>,
    },
    Trash {
        path: String,
        fingerprint: String,
        remove_caches: bool,
    },
    Delete {
        path: String,
        fingerprint: String,
        discard_unique_work: bool,
    },
    Restore {
        target: TrashTarget,
    },
    Purge {
        target: TrashTarget,
    },
}

impl ActionRequest {
    pub fn tier(&self) -> Tier {
        match self {
            ActionRequest::Fetch { .. }
            | ActionRequest::Pull { .. }
            | ActionRequest::FastForward { .. }
            | ActionRequest::Clone { .. }
            | ActionRequest::Switch {
                discard_changes: false,
                ..
            }
            | ActionRequest::Stash { .. } => Tier::Git,
            _ => Tier::Cleanup,
        }
    }

    /// The checks the protocol's schemas make beyond the shape serde decodes: non-empty lists, and
    /// trash ids that are UUIDs, since an id names a folder in the trash.
    pub fn is_valid(&self) -> bool {
        match self {
            ActionRequest::DeleteArchive { record } => {
                crate::config::is_uuid(&record.id) && crate::config::is_uuid(&record.share)
            }
            ActionRequest::DeleteBranches { branches, .. } => !branches.is_empty(),
            ActionRequest::DropStashes { stashes, .. } => !stashes.is_empty(),
            ActionRequest::Restore {
                target: TrashTarget::Checkout { id },
            }
            | ActionRequest::Purge {
                target: TrashTarget::Checkout { id },
            } => crate::config::is_uuid(id),
            _ => true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
    Bisect,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum SkipReason {
    Detached,
    NoCommits,
    NoUpstream,
    UpstreamGone,
    UncommittedChanges { files: Count },
    UnpushedCommits { commits: Count },
    OperationInProgress { operation: Operation },
    NothingToStash,
    NoChanges,
    AlreadyOnBranch,
    BranchInUse,
    NoSuchBranch,
    BranchChanged { branch: String },
    BranchCheckedOut { branch: String },
    DefaultBranch { branch: String },
    BranchExists { branch: String },
    NotInTrash,
    NoArchiveFolder,
    NoSuchWorktree,
    StashesChanged,
    NoSuchStash,
    HasWorktrees { count: Count },
    IsWorktree,
    DestinationTaken { path: String },
    DestinationsClash { path: String },
    UnreachableCommits { commits: Count },
    IgnoredFiles { files: Count },
    CheckoutUnavailable,
    ChangedSinceInspection,
    UniqueWork,
    NotAllowed { tier: Tier },
    AgentOutdated,
    RepositoriesOff,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SkippedBranch {
    pub branch: String,
    pub reason: SkipReason,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct MovedFolder {
    pub from: String,
    pub to: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum ActionResult {
    Fetched,
    FastForwarded {
        commits: Count,
    },
    UpToDate,
    Cloned,
    Switched {
        branch: String,
        stashed_files: Count,
        discarded_files: Count,
        saved_commits: Count,
    },
    Stashed {
        files: Count,
    },
    Discarded {
        files: Count,
    },
    BranchesDeleted {
        branches: Count,
        skipped: Vec<SkippedBranch>,
    },
    SharedArchived {
        record: Box<crate::actions::shared::Record>,
    },
    Archived {
        path: String,
        worktrees: Vec<MovedFolder>,
    },
    Unarchived {
        path: String,
        worktrees: Vec<MovedFolder>,
    },
    WorktreeRemoved {
        branch_deleted: bool,
        stashed_files: Count,
        discarded_files: Count,
        saved_commits: Count,
        deleted_ignored: Count,
    },
    StashesDropped {
        stashes: Count,
        missing: Count,
    },
    RebuildableCleared,
    Trashed {
        freed_bytes: Count,
    },
    Deleted,
    Restored {
        path: Option<String>,
        branch: Option<String>,
    },
    ArchiveDeleted {
        already_gone: bool,
    },
    Purged,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum ActionOutcome {
    Succeeded { result: ActionResult },
    Failed { message: String },
    Skipped { reason: SkipReason },
    Cancelled,
    Interrupted,
    MachineOffline,
}

pub fn failed(message: impl Into<String>) -> ActionOutcome {
    ActionOutcome::Failed {
        message: message.into(),
    }
}

pub fn skipped(reason: SkipReason) -> ActionOutcome {
    ActionOutcome::Skipped { reason }
}

pub fn succeeded(result: ActionResult) -> ActionOutcome {
    ActionOutcome::Succeeded { result }
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum ActionUpdate {
    Started,
    Progress {
        line: String,
    },
    Finished {
        outcome: ActionOutcome,
        output: Vec<String>,
    },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportedPermissions {
    pub repositories: bool,
    #[serde(rename = "t3-projects")]
    pub t3_projects: bool,
    #[cfg_attr(test, serde(default))]
    pub skills: bool,
    #[serde(rename = "library-folders")]
    #[cfg_attr(test, serde(default))]
    pub library_folders: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<crate::management::Status>,
    pub history_tools: Vec<HistoryTool>,
    pub allowed_tiers: Vec<Tier>,
    pub permissions: ReportedPermissions,
    pub policy_readable: bool,
    /// Whether the hub may send `Update`. Only release builds can replace themselves.
    pub updates_itself: bool,
    pub refreshes_limits: bool,
    pub reports_live_usage: bool,
    pub reports_containers: bool,
    pub controls_containers: bool,
    pub cleans_containers: bool,
    pub reads_container_logs: bool,
    pub checks_container_updates: bool,
    pub updates_services: bool,
    pub paces_git_status: bool,
    pub measures_disk_use: bool,
    pub checks_git_state: bool,
    pub checks_discard: bool,
    #[serde(default)]
    pub fast_forwards_branches: bool,
    pub checks_cleanup: bool,
    pub clears_rebuildable: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cleans_package_caches: bool,
    pub sends_project_files: bool,
    #[serde(default)]
    pub shared_archive: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub finds_borrowing_clones: bool,
    #[serde(default)]
    pub deletes_archives: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_bar_visible: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library_folders: Option<Vec<String>>,
}

// Checkouts.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
#[serde(tag = "_tag")]
pub enum RepositoryIdentity {
    Remote { host: String, path: String },
    RootCommit { sha: String },
}

impl RepositoryIdentity {
    pub fn key(&self) -> String {
        match self {
            RepositoryIdentity::Remote { host, path } => format!("remote:{host}/{path}"),
            RepositoryIdentity::RootCommit { sha } => format!("root:{sha}"),
        }
    }
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub original_path: Option<String>,
    pub staged: &'static str,
    pub unstaged: &'static str,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Capped<T> {
    pub items: Vec<T>,
    pub total: Count,
}

impl<T> Capped<T> {
    pub fn map<U>(&self, change: impl Fn(&T) -> U) -> Capped<U> {
        Capped {
            items: self.items.iter().map(change).collect(),
            total: self.total,
        }
    }
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Upstream {
    pub name: String,
    pub ahead: Count,
    pub behind: Count,
    pub gone: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Head {
    Branch {
        name: String,
        upstream: Option<Upstream>,
    },
    Detached {
        unpushed_commits: Count,
    },
    Unborn {
        name: String,
    },
}

impl Head {
    /// The branch name, unless HEAD is detached.
    pub fn name(&self) -> Option<&str> {
        match self {
            Head::Branch { name, .. } | Head::Unborn { name } => Some(name),
            Head::Detached { .. } => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub subject: String,
    pub committed_at: Utc,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BranchTip {
    pub sha: String,
    pub subject: String,
    pub committed_at: Utc,
    pub merged: bool,
    pub pushed: bool,
    pub local_commits: Count,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct LocalBranch {
    pub name: String,
    pub upstream: Option<Upstream>,
    pub tip: Option<BranchTip>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Stash {
    pub index: Count,
    pub message: String,
    pub sha: Option<String>,
    #[serde(rename = "createdAt", skip_serializing_if = "Option::is_none")]
    pub created_at: Option<Utc>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedBranch {
    pub name: String,
    pub r#ref: String,
    pub sha: String,
    pub subject: String,
    pub deleted_at: Utc,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedStash {
    pub r#ref: String,
    pub sha: String,
    pub message: String,
    pub dropped_at: Utc,
}

pub const DELETED_BRANCH_PREFIX: &str = "refs/fleetfrog/deleted/";
pub const DROPPED_STASH_PREFIX: &str = "refs/fleetfrog/stashes/";

/// When a dropped-stash ref (`refs/fleetfrog/stashes/<millis>/<index>`) was dropped.
pub fn parse_dropped_stash_ref(r#ref: &str) -> Option<i64> {
    let rest = r#ref.strip_prefix(DROPPED_STASH_PREFIX)?;
    let (millis, index) = rest.split_once('/')?;
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());

    (digits(millis) && digits(index)).then(|| millis.parse().ok())?
}

/// The branch a deleted-branch ref (`refs/fleetfrog/deleted/<millis>/<name>`) keeps, and when.
pub fn parse_deleted_ref(r#ref: &str) -> Option<(String, i64)> {
    let rest = r#ref.strip_prefix(DELETED_BRANCH_PREFIX)?;
    let (millis, name) = rest.split_once('/')?;

    if millis.is_empty()
        || !millis.bytes().all(|byte| byte.is_ascii_digit())
        || name.is_empty()
        || name.contains('\n')
    {
        return None;
    }

    Some((name.to_string(), millis.parse().ok()?))
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorktreeState {
    Present,
    Missing,
    Broken,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct LinkedWorktree {
    pub path: String,
    pub branch: Option<String>,
    pub state: WorktreeState,
}

#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub head: Head,
    pub operation: Option<Operation>,
    pub last_commit: Option<Commit>,
    pub changed: Capped<ChangedFile>,
    pub untracked: Capped<String>,
    pub stashes: Capped<Stash>,
    pub branches: Capped<LocalBranch>,
    pub default_branch: Option<String>,
    pub deleted_branches: Capped<DeletedBranch>,
    pub dropped_stashes: Capped<DroppedStash>,
    pub worktrees: Vec<LinkedWorktree>,
    pub last_fetched_at: Option<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_edited_at: Option<Utc>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct MergedPullRequest {
    pub number: Count,
    pub url: String,
    pub branch: String,
    pub sha: String,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PullRequest {
    pub number: Count,
    pub title: String,
    pub url: String,
    pub branch: String,
    pub draft: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubState {
    pub default_branch: String,
    pub remote_sha: String,
    pub tracking_sha: Option<String>,
    pub pull_requests: Vec<PullRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unmatched_pull_requests: Option<Vec<PullRequest>>,
    pub merged_pull_requests: Vec<MergedPullRequest>,
    pub checked_at: Utc,
}

#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum CheckoutStatus {
    Read { git: Box<GitStatus> },
    Failed { message: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Worktree {
    Main,
    Linked { main_path: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Placement {
    Repositories,
    Archive {
        original_path: Option<String>,
        archived_at: Option<Utc>,
    },
}

#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub path: String,
    pub identity: RepositoryIdentity,
    pub origin_url: Option<String>,
    pub directory_name: String,
    pub worktree: Worktree,
    pub placement: Placement,
    pub status: CheckoutStatus,
    pub github: Option<GithubState>,
    pub scanned_at: Utc,
}

// Trash and inspection.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrashedWorktree {
    pub original_path: String,
    pub trashed_path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrashedCheckout {
    pub id: String,
    pub original_path: String,
    pub identity: RepositoryIdentity,
    pub directory_name: String,
    pub branch: Option<String>,
    pub last_commit: Option<Commit>,
    pub trashed_at: Utc,
    pub size_bytes: Count,
    #[serde(default)]
    pub worktrees: Vec<TrashedWorktree>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SizedPath {
    pub path: String,
    pub size_bytes: Count,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum RemoteCheck {
    Fetched,
    NoRemote,
    Unreachable { message: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct UnpushedBranch {
    pub name: String,
    pub commits: Count,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub fingerprint: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub cache_deletion_fingerprint: String,
    pub size_bytes: Count,
    pub remote: RemoteCheck,
    pub unpushed_branches: Vec<UnpushedBranch>,
    pub unpushed_commits: Count,
    pub unpushed_tags: Count,
    pub operation: Option<Operation>,
    pub submodules: Count,
    pub stashes: Count,
    pub changed_files: Count,
    pub untracked_files: Count,
    pub ignored: Capped<SizedPath>,
    pub caches: Vec<SizedPath>,
    pub linked_worktrees: Count,
    pub broken_worktrees: Count,
    pub deletion_problem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub borrowing_clones: Option<Capped<String>>,
    pub names: CheckoutNames,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutNames {
    pub commits: Count,
    pub changed: Capped<String>,
    pub untracked: Capped<String>,
    pub stashes: Capped<String>,
    pub unpushed_tags: Capped<String>,
    pub commits_on_no_branch: Capped<String>,
    pub deleted_branches: Capped<String>,
    pub dropped_stashes: Capped<String>,
}

impl Inspection {
    /// Whether everything in the checkout can be had again from its remotes or rebuilt.
    pub fn nothing_unique(&self) -> bool {
        self.remote == RemoteCheck::Fetched
            && self.unpushed_commits == 0
            && self.unpushed_tags == 0
            && self.operation.is_none()
            && self.submodules == 0
            && self.stashes == 0
            && self.changed_files == 0
            && self.untracked_files == 0
            && self.ignored.total == 0
    }
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MissingWorktree {
    pub parent_missing: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInspection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored_stamp: Option<String>,
    pub sha: Option<String>,
    pub fingerprint: String,
    pub path: String,
    pub missing: Option<MissingWorktree>,
    pub branch: Option<String>,
    pub locked: Option<String>,
    pub changed_files: Count,
    pub untracked_files: Count,
    pub unreachable_commits: Count,
    pub nested_repository: Option<String>,
    pub ignored: Capped<SizedPath>,
    pub caches: Vec<SizedPath>,
    pub names: WorktreeNames,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct WorktreeNames {
    pub changed: Capped<String>,
    pub untracked: Capped<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum InspectionResult {
    SharedArchive {
        share: String,
        review: Option<crate::actions::shared::Review>,
    },
    BorrowingClones {
        clones: Capped<String>,
    },
    Inspected {
        inspection: Inspection,
    },
    WorktreeInspected {
        inspection: WorktreeInspection,
    },
    Failed {
        message: String,
    },
}

// Folders.

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum FolderOutcome {
    Created,
    AlreadyThere,
    Failed { message: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum FolderStatus {
    Unavailable,
    Folder,
    Missing,
    NotFolder,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ReportedRoot {
    pub path: String,
    pub status: FolderStatus,
    #[serde(rename = "resolvedPath", skip_serializing_if = "Option::is_none")]
    pub resolved_path: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DiskUseKind {
    Repositories,
    Rebuildable,
    Sessions,
    Containers,
    PackageCaches,
    Trash,
    Archive,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
pub struct DiskUsePart {
    pub name: String,
    pub bytes: u64,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
pub struct DiskUseGroup {
    pub kind: DiskUseKind,
    pub bytes: u64,
    pub incomplete: bool,
    pub parts: Vec<DiskUsePart>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct BuildFolder {
    pub path: String,
    pub stamp: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_ignored_stamp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_stamp: Option<String>,
    pub repository_key: String,
    pub folder_id: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub branch: Option<String>,
    pub commit: String,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutDiskUse {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rebuildable_folders: Vec<BuildFolder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleanup: Option<CleanupTarget>,
    pub path: String,
    pub bytes: u64,
    pub rebuildable_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub private_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub private_rebuildable_bytes: Option<u64>,
    pub changed_at: Option<Utc>,
    pub incomplete: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum LargeItemKind {
    Folder,
    Rebuildable,
    Temporary,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct LargeItem {
    pub path: String,
    pub kind: LargeItemKind,
    pub bytes: u64,
    pub incomplete: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LargeItems {
    pub items: Vec<LargeItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub complete_above_bytes: Option<u64>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiskUse {
    pub measured_at: Utc,
    pub disk: Disk,
    pub shares_blocks: bool,
    pub groups: Vec<DiskUseGroup>,
    pub checkouts: Vec<CheckoutDiskUse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub large_items: Option<LargeItems>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_snapshots: Option<usize>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "_tag")]
pub enum DiskUseResult {
    Measured { r#use: DiskUse },
    Failed { message: String },
}

// Hub commands and reports.

fn wait_seconds<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    u64::deserialize(deserializer).map(waitable)
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSchedule {
    #[serde(deserialize_with = "wait_seconds")]
    pub status_seconds: u64,
    #[serde(deserialize_with = "wait_seconds")]
    pub discovery_seconds: u64,
    #[serde(deserialize_with = "wait_seconds")]
    pub github_seconds: u64,
    #[serde(
        default,
        deserialize_with = "optional_wait_seconds",
        skip_serializing_if = "Option::is_none"
    )]
    pub live_usage_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dashboard_visible: bool,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    pub discovery_roots: Vec<String>,
    pub schedule: AgentSchedule,
    #[serde(deserialize_with = "Option::deserialize")]
    pub archive_folder: Option<String>,
    pub collect_sessions: Vec<HistoryTool>,
    #[serde(default = "first_limit_tools")]
    pub limit_tools: Vec<HistoryTool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decompressed_message_limit: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reads_t3_threads: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub saves_session_titles: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing_session_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub records_coding_agents: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watching_containers: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_quantum_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills: Option<crate::skills::Wanted>,
}

fn first_limit_tools() -> Vec<HistoryTool> {
    vec![HistoryTool::Codex, HistoryTool::ClaudeCode]
}

impl Configuration {
    pub fn tools_with_limits(&self) -> Vec<HistoryTool> {
        let mut tools = self.collect_sessions.clone();

        tools.retain(|tool| self.limit_tools.contains(tool));
        tools
    }
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedFile {
    pub path: String,
    pub original_path: Option<String>,
    pub staged: String,
    pub unstaged: String,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
pub struct ReviewedChanges {
    pub changed: Vec<ReviewedFile>,
    pub untracked: Vec<String>,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitGuard {
    pub repository_key: String,
    pub branch: Option<String>,
    pub commit: Option<String>,
    #[cfg_attr(test, serde(skip_serializing_if = "Option::is_none"))]
    pub upstream: Option<String>,
    #[cfg_attr(test, serde(skip_serializing_if = "Option::is_none"))]
    pub changes: Option<ReviewedChanges>,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum HubCommand {
    AgentSettings {
        request_id: String,
        revision: String,
        actor: String,
        operation: crate::management::Operation,
    },
    Configure(Configuration),
    Refresh {},
    RefreshLimits {},
    RunAction {
        run_id: String,
        request: ActionRequest,
        #[cfg_attr(test, serde(skip_serializing_if = "Option::is_none"))]
        guard: Option<Box<GitGuard>>,
    },
    RunCleanup {
        run_id: String,
        request: ActionRequest,
        target: Box<CleanupTarget>,
    },
    CancelAction {
        run_id: String,
    },
    CheckContainerUpdates {},
    UpdateService {
        request_id: String,
        request: crate::containers::service::Request,
    },
    ReadContainerLogs {
        request_id: String,
        window: crate::containers::logs::Window,
    },
    CancelContainerLogs {
        request_id: String,
    },
    MeasurePackageCaches {
        request_id: String,
    },
    StopMeasuringPackageCaches {
        request_id: String,
    },
    CleanPackageCache {
        request_id: String,
        tool: crate::disk_use::package_caches::Tool,
        stamp: String,
    },
    CleanContainers {
        request_id: String,
        items: Vec<crate::containers::cleanup::Item>,
    },
    ControlContainers {
        request_id: String,
        change: crate::containers::control::Change,
    },
    Transfer {
        request_id: String,
        request: crate::transfer::Request,
    },
    ReadLibraryFolder {
        request_id: String,
        request: crate::library_folders::Request,
    },
    CreateFolder {
        request_id: String,
        path: String,
    },
    T3Projects {
        request_id: String,
        request: crate::t3_code::projects::Request,
    },
    Inspect {
        request_id: String,
        path: String,
        #[serde(deserialize_with = "Option::deserialize")]
        worktree: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        local_only: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        shared_archive: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        borrowing_clones: Option<bool>,
    },
    MeasureDiskUse {
        request_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        repositories_only: Option<bool>,
    },
    StopMeasuringDiskUse {},
    /// Replaces the agent with the release of `version`, the hub's own, then restarts on it.
    Update {
        version: String,
    },
    SetMenuBar {
        visible: bool,
    },
}

#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum ScanReport {
    Discovery {
        checkouts: Vec<Checkout>,
        roots: Vec<ReportedRoot>,
        completed_at: Utc,
    },
    Trash {
        items: Vec<TrashedCheckout>,
    },
    Status {
        changed: Vec<Checkout>,
        removed_paths: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        unavailable_paths: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        discovered_roots: Option<Vec<ReportedRoot>>,
        completed_at: Utc,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn permissions_have_the_names_and_explanations_the_dashboard_shows() {
        let dashboard = include_str!("../../../packages/protocol/src/domain/agentSettings.ts");
        let consequences = dashboard
            .split_once("consequences = {")
            .and_then(|(_, rest)| rest.split_once("} satisfies"))
            .unwrap()
            .0;
        let consequences = consequences
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let names = dashboard
            .split_once("permissionNames = {")
            .and_then(|(_, rest)| rest.split_once('}'))
            .unwrap()
            .0;

        for tier in Tier::ALL {
            if tier != Tier::Management {
                let named = format!(": \"{}\",", tier.name());
                let line = names.lines().find(|line| line.ends_with(&named)).unwrap();

                assert_eq!(
                    line.trim()
                        .trim_end_matches(named.as_str())
                        .trim_matches('"'),
                    tier.as_str()
                );

                let explained = [
                    format!("{}: \"{}\",", tier.as_str(), tier.explanation()),
                    format!("\"{}\": \"{}\",", tier.as_str(), tier.explanation()),
                ];

                assert!(
                    explained.iter().any(|line| consequences.contains(line)),
                    "{}",
                    tier.as_str()
                );
            }
        }
    }

    #[test]
    fn a_wait_no_hub_should_ask_for_neither_spins_nor_overflows() {
        let schedule: AgentSchedule = serde_json::from_value(json!({
            "statusSeconds": 0,
            "discoverySeconds": u64::MAX,
            "githubSeconds": 900,
            "liveUsageSeconds": 0,
        }))
        .unwrap();

        assert!(schedule.status_seconds > 0 && schedule.live_usage_seconds > Some(0));
        assert!(
            std::time::Instant::now()
                .checked_add(std::time::Duration::from_secs(schedule.discovery_seconds))
                .is_some()
        );
        assert_eq!(schedule.github_seconds, 900);
        assert!(matches!(
            serde_json::from_value(json!({"_tag": "Wait", "seconds": 0})).unwrap(),
            LimitsTurn::Wait { seconds } if seconds > 0
        ));
    }

    #[test]
    fn encodes_tagged_unions_as_effect_does() {
        let outcome = succeeded(ActionResult::Switched {
            branch: "main".into(),
            stashed_files: 1,
            discarded_files: 0,
            saved_commits: 0,
        });

        assert_eq!(
            serde_json::to_value(outcome).unwrap(),
            json!({"_tag": "Succeeded", "result": {"_tag": "Switched", "branch": "main", "stashedFiles": 1, "discardedFiles": 0, "savedCommits": 0}})
        );
        assert_eq!(
            serde_json::to_value(skipped(SkipReason::OperationInProgress {
                operation: Operation::CherryPick
            }))
            .unwrap(),
            json!({"_tag": "Skipped", "reason": {"_tag": "OperationInProgress", "operation": "cherry-pick"}})
        );
        assert_eq!(
            serde_json::to_value(SkipReason::Detached).unwrap(),
            json!({"_tag": "Detached"})
        );
    }

    #[test]
    fn decodes_explicit_command_choices() {
        let command: HubCommand = serde_json::from_value(json!({
            "_tag": "RunAction",
            "runId": "r",
            "request": {"_tag": "Switch", "path": "/p", "branch": "b", "stashChanges":false, "discardChanges":false}
        }))
        .unwrap();

        match command {
            HubCommand::RunAction {
                request:
                    request @ ActionRequest::Switch {
                        stash_changes,
                        discard_changes,
                        ..
                    },
                ..
            } => {
                assert!(!stash_changes);
                assert!(!discard_changes);
                assert_eq!(request.tier(), Tier::Git);
            }
            other => panic!("unexpected {other:?}"),
        }

        let discarding: ActionRequest = serde_json::from_value(json!({
            "_tag": "Switch",
            "path": "/p",
            "branch": "b",
            "stashChanges": true,
            "discardChanges": true
        }))
        .unwrap();

        assert_eq!(discarding.tier(), Tier::Cleanup);

        let configure: HubCommand = serde_json::from_value(json!({
            "_tag": "Configure",
            "discoveryRoots": ["~/Projects"], "archiveFolder":null, "collectSessions":["codex", "grok-build"],
            "schedule": {"statusSeconds": 30, "discoverySeconds": 1800, "githubSeconds": 900}
        }))
        .unwrap();

        match configure {
            HubCommand::Configure(configuration) => {
                assert_eq!(configuration.archive_folder, None);
                assert_eq!(
                    configuration.collect_sessions,
                    [HistoryTool::Codex, HistoryTool::GrokBuild]
                );
                assert_eq!(configuration.tools_with_limits(), [HistoryTool::Codex]);
            }
            other => panic!("unexpected {other:?}"),
        }

        let restore: ActionRequest = serde_json::from_value(
            json!({"_tag": "Restore", "target": {"_tag": "Branch", "path": "/p", "ref": "refs/x"}}),
        )
        .unwrap();

        assert_eq!(
            restore,
            ActionRequest::Restore {
                target: TrashTarget::Branch {
                    path: "/p".into(),
                    r#ref: "refs/x".into()
                }
            }
        );
        assert!(serde_json::from_value::<HubCommand>(json!({"_tag": "Refresh"})).is_ok());
    }

    #[test]
    fn refuses_trash_ids_that_are_not_uuids() {
        let purge = |id: &str| ActionRequest::Purge {
            target: TrashTarget::Checkout { id: id.into() },
        };

        assert!(purge("0f8fad5b-d9cb-469f-a165-70867728950e").is_valid());
        assert!(!purge("../../Projects").is_valid());
    }

    #[test]
    fn parses_fleetfrog_refs() {
        assert_eq!(
            parse_deleted_ref("refs/fleetfrog/deleted/17/feature/x"),
            Some(("feature/x".into(), 17))
        );
        assert_eq!(parse_deleted_ref("refs/fleetfrog/deleted/x/y"), None);
        assert_eq!(
            parse_dropped_stash_ref("refs/fleetfrog/stashes/17/2"),
            Some(17)
        );
        assert_eq!(parse_dropped_stash_ref("refs/fleetfrog/stashes/17/a"), None);
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum HistoryTool {
    Codex,
    ClaudeCode,
    Deepseek,
    GrokBuild,
    Pi,
    Opencode,
    KimiCode,
    Antigravity,
    Zcode,
}

impl HistoryTool {
    pub const ALL: &[Self] = &[
        Self::Codex,
        Self::ClaudeCode,
        Self::Deepseek,
        Self::GrokBuild,
        Self::Pi,
        Self::Opencode,
        Self::KimiCode,
        Self::Antigravity,
        Self::Zcode,
    ];
}

pub const HISTORY_VERSION: u8 = 4;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub struct Recording {
    pub session: String,
    pub subagent: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct HistoryPosition {
    pub pieces: u64,
    pub chain: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivityPosition {
    pub reader: u32,
    pub events: u64,
    pub rows: u64,
    pub chain: String,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Serialize)]
pub struct HistoryActivity {
    pub version: u8,
    pub tool: HistoryTool,
    #[serde(flatten)]
    pub recording: Recording,
    pub transcript: HistoryPosition,
    pub from: ActivityPosition,
    pub to: ActivityPosition,
    pub rows: Vec<serde_json::Value>,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum HistoryActivityReply {
    Position { position: ActivityPosition },
    Held,
    Denied,
    Unavailable,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum HistoryReply {
    Position { position: HistoryPosition },
    Held,
    Denied,
    Unavailable,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum HistoryPositions {
    Positions {
        positions: Vec<Option<HistoryPosition>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        activity: Option<Vec<Option<ActivityPosition>>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        events: Option<u32>,
    },
    Denied,
    Unavailable,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOrigin {
    pub folder: Option<String>,
    pub repository: Option<RepositoryIdentity>,
    pub parent: Option<String>,
    pub forked_from: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize)]
pub struct HistoryPieces {
    pub version: u8,
    pub tool: HistoryTool,
    #[serde(flatten)]
    pub recording: Recording,
    pub target: Count,
    pub pieces: Vec<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize)]
#[serde(tag = "_tag")]
pub enum HistoryBatch {
    Start {
        #[serde(flatten)]
        batch: HistoryPieces,
        origin: HistoryOrigin,
    },
    Continue {
        #[serde(flatten)]
        batch: HistoryPieces,
        position: HistoryPosition,
    },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CollectionCounts {
    pub tool: HistoryTool,
    pub found: Count,
    pub collected: Count,
}

#[derive(Deserialize)]
pub struct AwaitedSessions {
    pub awaited: Vec<Recording>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct SessionTitle {
    pub session: String,
    pub title: Option<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindow {
    pub minutes: Option<u32>,
    pub name: Option<String>,
    pub used_percent: f64,
    pub resets_at: Option<Utc>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct LimitCredits {
    pub balance: Option<f64>,
    pub unlimited: bool,
    pub paying: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LimitReset {
    pub count: u32,
    pub name: Option<String>,
    pub expires_at: Option<Utc>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct LimitSpending {
    pub used: f64,
    pub limit: Option<f64>,
    pub currency: String,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "_tag")]
pub enum HomeLimits {
    Unchanged {
        tool: HistoryTool,
        home: String,
    },
    Read {
        tool: HistoryTool,
        home: String,
        account: Option<String>,
        plan: Option<String>,
        windows: Vec<LimitWindow>,
        #[serde(skip_serializing_if = "Option::is_none")]
        credits: Option<LimitCredits>,
        #[serde(skip_serializing_if = "Option::is_none")]
        resets: Option<Vec<LimitReset>>,
        #[serde(rename = "payAsYouGo", skip_serializing_if = "Option::is_none")]
        pay_as_you_go: Option<LimitSpending>,
        #[serde(rename = "checkedAt", skip_serializing_if = "Option::is_none")]
        checked_at: Option<Utc>,
    },
    NoLimits {
        tool: HistoryTool,
        home: String,
    },
    Failed {
        tool: HistoryTool,
        home: String,
    },
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum LimitsTurn {
    Read {
        home: usize,
    },
    Wait {
        #[serde(deserialize_with = "wait_seconds")]
        seconds: u64,
    },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum T3ThreadAnswer {
    Read {
        thread: String,
        title: String,
        link: Option<String>,
    },
    Missing {
        thread: String,
    },
    Failed {
        thread: String,
    },
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
pub struct ThreadSession {
    pub tool: HistoryTool,
    pub session: String,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum CodingAgentProgram {
    Installed {
        tool: HistoryTool,
        version: Option<String>,
    },
    NotInstalled {
        tool: HistoryTool,
    },
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize)]
#[serde(tag = "_tag")]
pub enum T3CodeTurn {
    Read {
        thread: String,
        #[serde(default)]
        sessions: Vec<ThreadSession>,
    },
    Wait {
        #[serde(deserialize_with = "wait_seconds")]
        seconds: u64,
    },
}

#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize), serde(bound(deserialize = "'de: 'static")))]
#[serde(tag = "tag", content = "payload", rename_all_fields = "camelCase")]
pub enum AgentRequest {
    Report {
        report: ScanReport,
    },
    ReportAgentSettings {
        request_id: String,
        problem: Option<String>,
        folders: Option<crate::management::Folders>,
    },
    Advertise {
        capabilities: AgentCapabilities,
    },
    BeginArchiveDeletion {
        run_id: String,
    },
    RegisterArchive {
        run_id: String,
        record: Box<crate::actions::shared::Record>,
    },
    ReportAction {
        run_id: String,
        update: ActionUpdate,
    },
    ReportTransfer {
        request_id: String,
        reply: crate::transfer::Reply,
    },
    ReportLibraryFolder {
        request_id: String,
        reply: crate::library_folders::Reply,
    },
    ReportFolder {
        request_id: String,
        outcome: FolderOutcome,
    },
    ReportT3Projects {
        request_id: String,
        reply: crate::t3_code::projects::Reply,
    },
    ReportContainerLogs {
        request_id: String,
        page: crate::containers::logs::Page,
    },
    ReportContainerControl {
        request_id: String,
        result: crate::containers::control::Outcome,
    },
    ReportContainers {
        reading: crate::containers::Reading,
    },
    ReportInspection {
        request_id: String,
        result: InspectionResult,
    },
    ReportPackageCaches {
        request_id: String,
        result: crate::disk_use::package_caches::Outcome,
    },
    ReportDiskUse {
        request_id: String,
        result: DiskUseResult,
    },
    ReportSessions {
        counts: Vec<CollectionCounts>,
    },
    ReportSessionTitles {
        tool: HistoryTool,
        titles: Vec<SessionTitle>,
    },
    ReportMissingSessions {
        tool: HistoryTool,
        missing: Vec<Recording>,
    },
    ReportLimits {
        homes: Vec<HomeLimits>,
    },
    #[cfg(any(target_os = "macos", test))]
    ReadMenuBar {
        refresh: bool,
    },
    ReportT3Code {
        version: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        answer: Option<T3ThreadAnswer>,
    },
    ReportCodingAgents {
        programs: Vec<CodingAgentProgram>,
    },
    ReadSkillList {},
    ReadSkillContents {
        checksum: String,
        offset: u64,
    },
    ReportSkills {
        report: crate::skills::Report,
    },
    HistoryPositions {
        version: u8,
        tool: HistoryTool,
        sessions: Vec<Recording>,
    },
    HistoryBatch(HistoryBatch),
    HistoryActivity(HistoryActivity),
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarPace {
    pub passed: f64,
    pub runs_out_at: Option<Utc>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarWindow {
    pub minutes: Option<u32>,
    pub model: Option<String>,
    pub used_percent: f64,
    pub resets_at: Option<Utc>,
    pub pace: Option<MenuBarPace>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarAccount {
    pub tool: String,
    pub plan: Option<String>,
    pub read_at: Utc,
    pub checking: bool,
    pub windows: Vec<MenuBarWindow>,
}

#[cfg(any(target_os = "macos", test))]
#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct MenuBarAlert {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub path: String,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarReset {
    pub id: String,
    pub tool: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_number: Option<usize>,
    pub kind: String,
    pub limits: Vec<String>,
    pub every_limit: bool,
    pub next_reset_at: Option<Utc>,
}

#[cfg(any(target_os = "macos", test))]
#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
pub struct MenuBarReading {
    pub dashboard: Option<String>,
    #[serde(default)]
    pub alerts: Vec<MenuBarAlert>,
    #[serde(default)]
    pub resets: Vec<MenuBarReset>,
    pub limits: Vec<MenuBarAccount>,
    #[serde(rename = "linkedMachines")]
    pub linked_machines: Option<Vec<String>>,
}

impl Request for AgentRequest {
    fn repeats_until_stored(&self) -> bool {
        matches!(
            self,
            AgentRequest::ReportAction {
                update: ActionUpdate::Finished { .. },
                ..
            }
        )
    }
}

#[cfg(test)]
mod wire_fixtures;
