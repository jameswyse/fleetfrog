import activity from "../domain/sessionActivity.recorded.json" with { type: "json" };

import type { HistoryTool } from "../domain/history.ts";

const id = "00000000-0000-4000-8000-000000000001";
const runId = id;
const requestId = "fixture";
const path = "/fixture/repo";
const worktree = "/fixture/linked";
const fingerprint = "fixture";
const branch = "topic";
const sha = "a".repeat(40);
const message = "fixture failure";
const at = "2026-01-01T00:00:00.000Z";
const version = "1.2.3";
const url = "https://git.example.invalid/fixture/repo";
const secondId = "00000000-0000-4000-8000-000000000003";

const tiers = [
  "git",
  "cleanup",
  "update",
  "sessions",
  "containers",
  "container-control",
  "container-cleanup",
  "send",
  "receive",
  "management",
];

const operations = ["merge", "rebase", "cherry-pick", "revert", "bisect"];
const fileStates = [".", "M", "T", "A", "D", "R", "C", "U"];
const worktreeStates = ["Present", "Missing", "Broken"];
type WireValue = string | number | boolean | null | readonly WireValue[] | WireFields;
type WireFields = { readonly [key: string]: WireValue };
const tag = (name: string, fields: WireFields = {}) => ({ _tag: name, ...fields });

const rpc = (
  payload: readonly unknown[],
  success: readonly unknown[] = [null],
  error: readonly unknown[] = [tag("Unauthorised")],
) => ({ payload, success, error: [...error, tag("StorageUnavailable")] });

const serviceReview = {
  id: "c",
  name: "web",
  tag: "app:latest",
  previous: "old",
  target: "new",
  digest: "digest",
  settings: "config",
  volumes: ["data"],
  files: {
    count: 1,
    paths: ["/app.conf"],
    fingerprint: "files",
    runtime: { count: 1, paths: ["/uploads/photo.jpg"] },
  },
  changes: ["Cmd"],
  shared: ["site"],
};

const transfer = {
  id,
  source: path,
  destination: "/inbox",
  files: [{ path: "tool", size: 16, modified: "123", executable: true }],
};

const machine = {
  hostname: "fixture.invalid",
  prettyName: null,
  homeDirectory: "/fixture",
  agentVersion: version,
  agentRuntime: "rust",
};

const system = {
  os: "fixture",
  architecture: "arm64",
  cpu: { model: "fixture", cores: 4 },
  memoryBytes: 8192,
  bootedAt: at,
  versions: { git: "2.0.0", nodejs: "24.11.0", pnpm: "10.7.1", docker: "29.0.2" },
};

const statsOnlyMachine = {
  ...machine,
  platform: "windows",
  supports: [],
  githubCli: tag("Unavailable", { reason: "missing" }),
  system: { ...system, versions: { git: null }, model: null, kind: null, hypervisor: null },
};

const machines = [
  ...["server", "cloud", "linux", "desktop", "laptop", "mac-mini", "mac-studio"].map((kind) => ({
    ...machine,
    platform: kind.startsWith("mac-") ? "darwin" : "linux",
    githubCli: tag("Available", { login: "fixture" }),
    system: {
      ...system,
      model: { name: "fixture", detail: kind === "laptop" ? "fixture" : null },
      kind,
      hypervisor: kind === "cloud" ? "fixture" : null,
    },
  })),
  {
    ...machine,
    prettyName: "Fixture",
    agentCommit: "0a1b2c3d4",
    platform: "linux",
    githubCli: tag("Unavailable", { reason: "missing" }),
    system: { ...system, versions: { git: null }, model: null, kind: null, hypervisor: null },
  },
  statsOnlyMachine,
];

const targets = [
  tag("Branch", { path, ref: "refs/fixture/branch" }),
  tag("Stash", { path, ref: "refs/fixture/stash" }),
  tag("Checkout", { id }),
];

const rebuildableFolders = [{ path: "node_modules", stamp: "measured" }];
const clear = tag("ClearRebuildable", { path, folders: rebuildableFolders });

const sharedReview = {
  beforeBytes: 100,
  keptBytes: 80,
  files: 5,
  excluded: ["node_modules"],
  kept: [".env"],
  fingerprint: "a".repeat(64),
};

const sharedRecord = {
  id,
  share: secondId,
  originalPath: path,
  archivedAt: at,
  review: sharedReview,
  filesHash: "b".repeat(64),
  bundleHash: "c".repeat(64),
  storedBytes: 150,
};

const actions = ["Fetch", "Stash", "Discard", "Archive", "Unarchive"]
  .map((name) => tag(name, { path }))
  .concat([
    clear,
    tag("ShareArchive", { path, fingerprint: sharedReview.fingerprint }),
    tag("DeleteArchive", { record: sharedRecord }),
    tag("RestoreArchive", { path, record: sharedRecord }),
    tag("Pull", { path, repositoryKey: "remote:git.example.invalid/fixture/repo" }),
    tag("FastForward", {
      path,
      repositoryKey: "remote:git.example.invalid/fixture/repo",
      branch: { name: branch, sha },
      upstream: "origin/parked",
    }),
    tag("Clone", { url, destination: path }),
    tag("Switch", { path, branch, stashChanges: false, discardChanges: false }),
    tag("Switch", { path, branch, stashChanges: true, discardChanges: false }),
    tag("DeleteBranches", { path, branches: [{ name: branch, sha }] }),
    tag("RemoveWorktree", {
      path,
      worktree,
      fingerprint,
      deleteBranch: { name: branch, sha },
      discardChanges: false,
    }),
    tag("RemoveWorktree", {
      path,
      worktree,
      fingerprint,
      deleteBranch: null,
      discardChanges: true,
    }),
    tag("DropStashes", { path, stashes: [{ index: 1, sha }] }),
    tag("Trash", { path, fingerprint, removeCaches: true }),
    tag("Delete", { path, fingerprint, discardUniqueWork: false }),
    tag("Delete", { path, fingerprint, discardUniqueWork: true }),
    ...["Restore", "Purge"].flatMap((name) => targets.map((target) => tag(name, { target }))),
  ]);

const run = (request: WireFields) => tag("RunAction", { runId, request });

const historyTools = [
  "codex",
  "claude-code",
  "deepseek",
  "grok-build",
  "pi",
  "opencode",
  "kimi-code",
  "antigravity",
  "zcode",
];

const capabilities = {
  settings: { revision: "one", hasSend: true, hasReceive: true, hasLibrary: true },
  historyTools,
  allowedTiers: tiers,
  permissions: { repositories: true, "t3-projects": true, skills: true, "library-folders": true },
  policyReadable: true,
  updatesItself: true,
  refreshesLimits: true,
  reportsLiveUsage: true,
  reportsContainers: true,
  controlsContainers: true,
  cleansContainers: true,
  cleansPackageCaches: true,
  readsContainerLogs: true,
  updatesServices: true,
  checksContainerUpdates: true,
  pacesGitStatus: true,
  measuresDiskUse: true,
  checksGitState: true,
  checksDiscard: true,
  fastForwardsBranches: true,
  checksCleanup: true,
  clearsRebuildable: true,
  sendsProjectFiles: true,
  sharedArchive: true,
  findsBorrowingClones: true,
  deletesArchives: true,
  menuBarVisible: true,
  linkGroup: "q7Yt2v0d3yB0mO1kq9Jp5u6rN8sX4wZaCeFgHiLbKjE",
  libraryFolders: [path],
};

const unreadablePolicy = {
  ...capabilities,
  allowedTiers: [],
  permissions: {
    repositories: false,
    "t3-projects": false,
    skills: false,
    "library-folders": false,
  },
  policyReadable: false,
};

const configuration = {
  discoveryRoots: ["/fixture"],
  schedule: { statusSeconds: 10, discoverySeconds: 600, githubSeconds: 300 },
  collectSessions: historyTools,
  limitTools: ["codex", "claude-code", "grok-build", "antigravity"],
};

const cleanup = {
  repositoryKey: "remote:git.example.invalid/fixture/repo",
  folderId: "fixture",
  branch,
  commit: sha,
};

const t3Changes = [
  {
    id,
    project: tag("New", { id, title: "Orchard", folder: { path, repository: true } }),
    title: null,
    icon: tag("Lucide", { name: "apple", color: "green" }),
    folders: [{ path: worktree, repository: false }],
    restore: false,
    archive: [secondId],
  },
  {
    id: secondId,
    project: tag("Existing", { id: secondId, folder: path }),
    title: "Orchard",
    icon: tag("Picture", { png: "iVBORw0KGgo=" }),
    folders: [],
    restore: true,
    archive: [],
  },
  {
    id,
    project: tag("Existing", { id, folder: path }),
    title: null,
    icon: null,
    folders: [],
    restore: false,
    archive: [secondId],
  },
];

const stream = [
  tag("Configure", { ...configuration, archiveFolder: null }),
  tag("Configure", {
    ...configuration,
    schedule: { ...configuration.schedule, liveUsageSeconds: 2, dashboardVisible: true },
    archiveFolder: null,
  }),
  tag("Configure", {
    ...configuration,
    archiveFolder: "/fixture/archive",
    decompressedMessageLimit: 2_097_152,
    readsT3Threads: true,
    savesSessionTitles: true,
    missingSessionSeconds: 3600,
    recordsCodingAgents: true,
    watchingContainers: true,
    postQuantumFingerprint: "AB:CD:EF",
    skills: { version: 3, checksum: "a".repeat(64) },
  }),
  tag("Refresh"),
  tag("SetMenuBar", { visible: false }),
  tag("RefreshLimits"),
  tag("CheckContainerUpdates"),
  ...actions.map(run),
  ...[
    clear,
    tag("Archive", { path }),
    tag("Delete", { path, fingerprint, discardUniqueWork: false }),
    tag("Trash", { path, fingerprint, removeCaches: true }),
    tag("RemoveWorktree", {
      path,
      worktree,
      fingerprint,
      discardChanges: false,
      deleteBranch: null,
    }),
  ].map((request) =>
    tag("RunCleanup", {
      runId,
      request,
      target:
        request._tag === "RemoveWorktree"
          ? { ...cleanup, branch: null, buildStamp: "builds", reviewedIgnoredStamp: "reviewed" }
          : cleanup,
    }),
  ),
  tag("RunAction", {
    runId,
    request: tag("Pull", { path, repositoryKey: "remote:git.example.invalid/fixture/repo" }),
    guard: {
      repositoryKey: "remote:git.example.invalid/fixture/repo",
      branch,
      commit: sha,
      upstream: "origin/main",
    },
  }),
  tag("RunAction", {
    runId,
    request: tag("Stash", { path }),
    guard: {
      repositoryKey: "remote:git.example.invalid/fixture/repo",
      branch,
      commit: sha,
      changes: {
        changed: fileStates.map((state, i) => ({
          path: "tracked",
          originalPath: i === 0 ? null : "old",
          staged: state,
          unstaged: state,
        })),
        untracked: ["new"],
      },
    },
  }),
  tag("RunAction", {
    runId,
    request: tag("Switch", { path, branch, stashChanges: false, discardChanges: false }),
    guard: { repositoryKey: "remote:git.example.invalid/fixture/repo", branch: null, commit: null },
  }),
  tag("CancelAction", { runId }),
  tag("ReadContainerLogs", {
    requestId,
    window: { container: "c", lines: 500, since: null, until: null },
  }),
  tag("ReadContainerLogs", {
    requestId,
    window: { container: "c", lines: 500, since: at, until: at },
  }),
  ...["inspect", "review"].map((action) =>
    tag("UpdateService", { requestId, request: { action, id: "c" } }),
  ),
  ...["update", "restore"].map((action) =>
    tag("UpdateService", { requestId, request: { action, review: serviceReview } }),
  ),
  tag("CancelContainerLogs", { requestId }),
  tag("CleanContainers", {
    requestId,
    items: [
      {
        kind: "containers",
        id: "a",
        name: "worker",
        detail: "demo",
        stoppedAt: at,
        size: 12,
        createdAt: null,
      },
    ],
  }),
  ...["built", "registry"].map((origin) =>
    tag("CleanContainers", {
      requestId,
      items: [
        {
          kind: "images",
          id: "image",
          name: "demo",
          detail: "abc",
          size: 200,
          createdAt: null,
          origin,
        },
      ],
    }),
  ),
  tag("CleanContainers", {
    requestId,
    items: [
      {
        kind: "networks",
        id: "network",
        name: "app_default",
        detail: "bridge",
        size: null,
        createdAt: null,
      },
    ],
  }),
  tag("CleanContainers", {
    requestId,
    items: [
      { kind: "volumes", id: "files", name: "files", detail: "local", size: null, createdAt: at },
    ],
  }),
  ...["start", "stop", "restart"].map((action, i) =>
    tag("ControlContainers", {
      requestId,
      change: {
        action,
        project: i === 0 ? null : "photos",
        members: [{ id: "c", name: "web", state: "running" }],
      },
    }),
  ),
  ...[
    tag("List", { receive: false, folder: path }),
    tag("List", { receive: true, folder: ".", rootsOnly: true }),
    tag("Offer", {
      id,
      peer: secondId,
      folder: path,
      names: ["tool"],
      destination: "/inbox",
      legacyReceiver: true,
    }),
    tag("Check", { peer: secondId, manifest: transfer }),
    tag("Start", { id, replace: false }),
    tag("Poll", { id }),
    tag("Cancel", { id }),
  ].map((request) => tag("Transfer", { requestId, request })),
  ...[
    tag("List", { folder: path, path: "", after: 0 }),
    tag("List", { folder: path, path: "plans", after: 500 }),
    tag("Read", { folder: path, path: "plans/roadmap.md", offset: 0 }),
    tag("Read", { folder: path, path: "plans/roadmap.md", offset: 262_144, stamp: "7-9-1-2-3-4" }),
  ].map((request) => tag("ReadLibraryFolder", { requestId, request })),
  ...[
    tag("Folders", {}),
    ...[
      "repositories",
      "t3-projects",
      "skills",
      "library-folders",
      ...tiers.filter((t) => t !== "management"),
    ].map((tier) => tag("Permission", { tier, allow: true })),
    tag("Exclude", { path }),
    tag("Include", { path }),
    tag("RemoveTransferFolder", { path, receive: false }),
    tag("ShowInLibrary", { path }),
    tag("HideFromLibrary", { path }),
  ].map((operation) =>
    tag("AgentSettings", { requestId, revision: "one", actor: "admin", operation }),
  ),
  tag("CreateFolder", { requestId, path }),
  ...[
    tag("Read", { folders: [path] }),
    ...t3Changes.map((change) => tag("Change", { changes: [change] })),
    tag("Change", { changes: t3Changes }),
  ].map((request) => tag("T3Projects", { requestId, request })),
  tag("Inspect", { requestId, path, worktree: null }),
  tag("Inspect", { requestId, path, worktree: null, localOnly: true }),
  tag("Inspect", { requestId, path, worktree }),
  tag("Inspect", { requestId, path, worktree: null, sharedArchive: true }),
  tag("Inspect", { requestId, path, worktree: null, borrowingClones: true }),
  tag("MeasurePackageCaches", { requestId }),
  tag("StopMeasuringPackageCaches", { requestId }),
  ...["pnpm", "go"].map((tool) =>
    tag("CleanPackageCache", { requestId, tool, stamp: "a".repeat(64) }),
  ),
  tag("MeasureDiskUse", { requestId }),
  tag("MeasureDiskUse", { requestId, repositoriesOnly: true }),
  tag("StopMeasuringDiskUse"),
  tag("Update", { version }),
];

const weekly = { minutes: 10_080, name: null, usedPercent: 0.5, resetsAt: at };

const Pair = rpc(
  machines.map((info) => ({ code: "fixture", info, suggestedRoots: ["/fixture"] })),
  [
    { machineId: id, token: "synthetic" },
    { machineId: id, token: "synthetic", features: { repositories: true, sessions: false } },
  ],
  [tag("InvalidPairingCode")],
);

const Connect = {
  ...rpc([
    ...machines.map((info) => ({ info, capabilities })),
    { info: machines[0], capabilities: unreadablePolicy },
  ]),
  stream,
};

const capped = <Item = WireValue>(...items: Item[]) => ({ items, total: items.length });
const commit = { sha, subject: "fixture", committedAt: at };
const upstream = { name: "origin/topic", ahead: 1, behind: 2, gone: false };

const fullGit = {
  head: tag("Branch", { name: branch, upstream }),
  lastCommit: commit,
  changed: capped({ path: "new", originalPath: "old", staged: "R", unstaged: "." }),
  untracked: capped("file"),
  lastFetchedAt: at,
  lastEditedAt: at,
  operation: "cherry-pick",
  stashes: capped({ index: 1, message: "fixture", sha, createdAt: at }),
  branches: capped({
    name: branch,
    upstream,
    tip: { ...commit, merged: false, pushed: true, localCommits: 1 },
  }),
  defaultBranch: "main",
  deletedBranches: capped({
    name: branch,
    ref: "refs/fixture/branch",
    sha,
    subject: "fixture",
    deletedAt: at,
  }),
  droppedStashes: capped({ ref: "refs/fixture/stash", sha, message: "fixture", droppedAt: at }),
  worktrees: worktreeStates.map((state) => ({ path: worktree, branch, state })),
};

const github = {
  defaultBranch: "main",
  remoteSha: sha,
  trackingSha: null,
  pullRequests: [{ number: 1, title: "fixture", url, branch, draft: false }],
  checkedAt: at,
};

const remoteIdentity = tag("Remote", { host: "git.example.invalid", path: "fixture/repo" });
const rootIdentity = tag("RootCommit", { sha });
const directoryName = "repo";

const full = {
  path,
  identity: remoteIdentity,
  directoryName,
  worktree: tag("Main"),
  scannedAt: at,
  originUrl: url,
  placement: tag("Repositories"),
  status: tag("Read", { git: fullGit }),
  github: {
    ...github,
    unmatchedPullRequests: [{ number: 19, title: "Repair the valve", url, branch, draft: false }],
    mergedPullRequests: [{ number: 2, url, branch, sha }],
  },
};

const other = {
  ...full,
  originUrl: null,
  identity: rootIdentity,
  github: null,
  worktree: tag("Linked", { mainPath: path }),
  path: worktree,
  placement: tag("Archive", { originalPath: path, archivedAt: at }),
  status: tag("Failed", { message }),
};

const minimal = {
  ...full,
  placement: tag("Archive", { originalPath: null, archivedAt: null }),
  status: tag("Read", {
    git: {
      ...fullGit,
      head: tag("Branch", { name: branch, upstream: null }),
      lastCommit: null,
      changed: capped({ path: "new", originalPath: null, staged: "A", unstaged: "." }),
      lastFetchedAt: null,
      operation: null,
      stashes: capped({ index: 1, message: "fixture", sha: null }),
      branches: capped({ name: branch, upstream: null, tip: null }),
      defaultBranch: null,
      worktrees: [{ path: worktree, branch: null, state: "Present" }],
    },
  }),
  github: { ...github, trackingSha: sha, mergedPullRequests: [] },
};

const changedFiles = fileStates.map((state) => ({
  path: "new",
  originalPath: "old",
  staged: state,
  unstaged: state,
}));

const checkouts = [
  full,
  other,
  minimal,
  ...operations.map((operation) => ({
    ...full,
    status: tag("Read", {
      git: {
        ...fullGit,
        head:
          operation === "merge"
            ? tag("Detached", { unpushedCommits: 3 })
            : tag("Unborn", { name: branch }),
        operation,
        changed: capped(...changedFiles),
      },
    }),
  })),
];

const trash = {
  id,
  originalPath: path,
  identity: remoteIdentity,
  directoryName,
  branch,
  lastCommit: commit,
  trashedAt: at,
  sizeBytes: 180,
};

const reported = (report: unknown) => ({ report });

const Report = rpc(
  [
    tag("Discovery", {
      checkouts,
      roots: [
        { path, status: "Folder", resolvedPath: "/fixture/volume" },
        { path, status: "Missing" },
        { path, status: "NotFolder" },
      ],
      completedAt: at,
    }),
    tag("Status", {
      changed: checkouts,
      removedPaths: [path],
      unavailablePaths: [worktree],
      discoveredRoots: ["Folder", "Missing", "NotFolder", "Unavailable"].map((status) => ({
        path,
        status,
        ...(status === "Folder" && { resolvedPath: "/fixture/volume" }),
      })),
      completedAt: at,
    }),
    tag("Trash", {
      items: [
        { ...trash, worktrees: [{ originalPath: worktree, trashedPath: "/fixture/trash" }] },
        {
          ...trash,
          id: secondId,
          identity: rootIdentity,
          branch: null,
          lastCommit: null,
          worktrees: [],
        },
      ],
    }),
  ].map(reported),
);

const reasons = [
  "Detached",
  "NoCommits",
  "NoUpstream",
  "UpstreamGone",
  "NothingToStash",
  "NoChanges",
  "AlreadyOnBranch",
  "BranchInUse",
  "NoSuchBranch",
  "NotInTrash",
  "NoArchiveFolder",
  "NoSuchWorktree",
  "StashesChanged",
  "NoSuchStash",
  "IsWorktree",
  "CheckoutUnavailable",
  "ChangedSinceInspection",
  "UniqueWork",
  "AgentOutdated",
  "RepositoriesOff",
]
  .map((name) => tag(name))
  .concat([
    tag("UncommittedChanges", { files: 1 }),
    tag("UnpushedCommits", { commits: 2 }),
    ...operations.map((operation) => tag("OperationInProgress", { operation })),
    ...["BranchChanged", "BranchCheckedOut", "DefaultBranch", "BranchExists"].map((name) =>
      tag(name, { branch }),
    ),
    tag("HasWorktrees", { count: 1 }),
    tag("DestinationTaken", { path }),
    tag("DestinationsClash", { path }),
    tag("UnreachableCommits", { commits: 3 }),
    tag("IgnoredFiles", { files: 1 }),
    ...tiers.map((tier) => tag("NotAllowed", { tier })),
  ]);

const moved = [{ from: path, to: worktree }];
const counts = { stashedFiles: 1, discardedFiles: 0, savedCommits: 2 };

const results = [
  tag("Fetched"),
  tag("FastForwarded", { commits: 2 }),
  tag("UpToDate"),
  tag("Cloned"),
  tag("Switched", { branch, ...counts }),
  tag("Stashed", { files: 1 }),
  tag("Discarded", { files: 1 }),
  tag("BranchesDeleted", {
    branches: 1,
    skipped: reasons.map((reason) => ({ branch, reason })),
  }),
  tag("SharedArchived", { record: sharedRecord }),
  tag("Archived", { path, worktrees: moved }),
  tag("Unarchived", { path, worktrees: moved }),
  tag("WorktreeRemoved", { ...counts, deletedIgnored: 1, branchDeleted: true }),
  tag("StashesDropped", { stashes: 2, missing: 1 }),
  tag("RebuildableCleared"),
  tag("Trashed", { freedBytes: 10 }),
  tag("Deleted"),
  tag("Restored", { path, branch: null }),
  tag("Restored", { path: null, branch }),
  tag("ArchiveDeleted", { alreadyGone: false }),
  tag("Purged"),
];

const update = (value: WireFields) => ({ runId, update: value });
const finish = (outcome: WireFields) => update(tag("Finished", { outcome, output: ["line"] }));
const success = (result: WireFields) => finish(tag("Succeeded", { result }));

const ReportAction = rpc([
  update(tag("Started")),
  update(tag("Progress", { line: "line" })),
  ...results.map(success),
  ...reasons.map((reason) => finish(tag("Skipped", { reason }))),
  finish(tag("Failed", { message })),
  finish(tag("Cancelled")),
  finish(tag("Interrupted")),
  finish(tag("MachineOffline")),
]);

const basics = {
  fingerprint,
  changedFiles: 0,
  untrackedFiles: 1,
  ignored: capped({ path, sizeBytes: 100 }),
  caches: [{ path, sizeBytes: 30 }],
};

const worktreeNames = { changed: capped(), untracked: capped(path) };

const inspection = {
  ...basics,
  sizeBytes: 200,
  unpushedBranches: [{ name: branch, commits: 1 }],
  unpushedCommits: 1,
  unpushedTags: 0,
  submodules: 0,
  stashes: 0,
  linkedWorktrees: 1,
  brokenWorktrees: 0,
  deletionProblem: null,
  names: {
    ...worktreeNames,
    stashes: capped(),
    unpushedTags: capped(),
    commits: 1,
    commitsOnNoBranch: capped("aaaaaaa fixture"),
    deletedBranches: capped(branch),
    droppedStashes: capped("On topic: fixture"),
  },
};

const inspectionCases = [
  { operation: null, remote: tag("Fetched"), cacheDeletionFingerprint: "caches:" + "1".repeat(64) },
  ...operations.map((operation) => ({ operation, remote: tag("Fetched") })),
  { operation: null, remote: tag("NoRemote") },
  { operation: null, remote: tag("Unreachable", { message }), deletionProblem: message },
  { operation: null, remote: tag("Fetched"), borrowingClones: capped(path) },
];

const diskUseKinds = [
  "repositories",
  "rebuildable",
  "sessions",
  "containers",
  "package-caches",
  "trash",
  "archive",
];

const checkoutDiskUse = {
  path,
  bytes: 4096,
  rebuildableBytes: 1024,
  privateBytes: 3072,
  privateRebuildableBytes: 512,
  changedAt: at,
  incomplete: false,
};

const diskUse = {
  measuredAt: at,
  disk: {
    name: "/",
    holdsHome: true,
    totalBytes: 16_384,
    freeBytes: 8192,
    purgeableBytes: 0,
  },
  sharesBlocks: false,
  groups: diskUseKinds.map((kind) => ({
    kind,
    bytes: 1024,
    incomplete: kind === "containers",
    parts: [{ name: "fixture", bytes: 1024 }],
  })),
  checkouts: [
    { ...checkoutDiskUse, cleanup, rebuildableFolders },
    {
      ...checkoutDiskUse,
      path: worktree,
      changedAt: null,
      cleanup: { ...cleanup, branch: null, buildStamp: "builds" },
    },
  ],
};

const diskUseWithLargeItems = {
  ...diskUse,
  largeItems: {
    completeAboveBytes: 1_000_000_000,
    items: ["folder", "rebuildable", "temporary"].map((kind) => ({
      path: `/fixture/${kind}`,
      kind,
      bytes: 2_000_000_000,
      incomplete: kind === "folder",
    })),
  },
  localSnapshots: 2,
};

const worktreeInspection = {
  ignoredStamp: "reviewed",
  ...basics,
  path: worktree,
  sha,
  branch: null,
  locked: "fixture lock",
  missing: null,
  unreachableCommits: 1,
  nestedRepository: null,
  names: worktreeNames,
};

const start = { pieces: 0, chain: "" };

const checkpoint = {
  pieces: 1,
  chain: "3462980d024dff16fd6a6b54cfe4fc5ed131d2c98f67a6a49c7b135a99ea4ea6",
};

const complete = {
  pieces: 2,
  chain: "4aa228aa91c37875c074078a286853ba90261cf536a373e787f15f7be2f934a6",
};

const activityPosition = {
  reader: 1,
  events: 4,
  rows: 2,
  chain: "0f8fad5bd9cb469fa16570867728950e",
};

const session = "00000000-0000-4000-8000-000000000002";

const keys: readonly ({ tool: HistoryTool } & WireFields)[] = [
  { version: 4, tool: "deepseek", session, subagent: null },
  { version: 4, tool: "grok-build", session, subagent: null },
  { version: 4, tool: "pi", session, subagent: null },
  { version: 4, tool: "opencode", session, subagent: null },
  { version: 4, tool: "kimi-code", session, subagent: null },
  { version: 4, tool: "antigravity", session, subagent: null },
  { version: 4, tool: "zcode", session, subagent: null },
  { version: 4, tool: "codex", session, subagent: null },
  { version: 4, tool: "claude-code", session, subagent: "a1b2c3" },
];

const origins = [
  { folder: null, repository: null, parent: null, forkedFrom: null },
  {
    folder: path,
    repository: tag("Remote", { host: "example.test", path: "orchard" }),
    parent: session,
    forkedFrom: null,
  },
  {
    folder: path,
    repository: tag("RootCommit", { sha: "abcd1234" }),
    parent: null,
    forkedFrom: session,
  },
];

const replies = (position: WireFields) => [
  tag("Position", { position }),
  tag("Position", { position: checkpoint }),
  tag("Held"),
  tag("Denied"),
  tag("Unavailable"),
];

const ahead = {
  minutes: 10_080,
  model: null,
  usedPercent: 62.5,
  resetsAt: at,
  pace: { passed: 0.5, runsOutAt: at },
};

const behind = {
  minutes: 300,
  model: "Spark",
  usedPercent: 10.5,
  resetsAt: at,
  pace: { passed: 0.5, runsOutAt: null },
};

export const wireMessages = {
  Pair,
  Connect,
  Report,
  Advertise: rpc([{ capabilities }, { capabilities: unreadablePolicy }]),
  BeginArchiveDeletion: rpc([{ runId }], [true, false]),
  RegisterArchive: rpc([{ runId, record: sharedRecord }], [true, false]),
  ReportAction,
  ReportAgentSettings: rpc([
    {
      requestId,
      problem: null,
      folders: { excluded: [path], send: [path], receive: [path], library: [path] },
    },
    { requestId, problem: message, folders: null },
  ]),
  ReportTransfer: rpc(
    [
      tag("Listed", {
        roots: [path],
        folder: path,
        entries: [
          { name: "tool", size: 16 },
          { name: "sub", size: null },
        ],
      }),
      tag("Offered", { manifest: transfer }),
      tag("Offered", {
        manifest: transfer,
        omitted: { count: 1, items: [{ path: "bundle/.env", reason: "hidden" }] },
      }),
      tag("Checked", { folder: path, previous: [null, 8] }),
      tag("Running", { bytes: 8 }),
      tag("Reconnecting", { bytes: 0 }),
      tag("Complete"),
      tag("Cancelled"),
      tag("Failed", { message }),
    ].map((reply) => ({ requestId, reply })),
  ),
  ReportLibraryFolder: rpc(
    [
      tag("Listed", {
        entries: [
          { name: "plans", size: null, modified: "2026-01-01T00:00:00.000Z" },
          { name: "roadmap.md", size: 16, modified: "2026-01-01T00:00:00.000Z" },
        ],
        next: null,
      }),
      tag("Listed", { entries: [], next: 500 }),
      tag("Read", {
        bytes: "IyBSb2FkbWFw",
        size: 9,
        modified: "2026-01-01T00:00:00.000Z",
        stamp: "7-9-1-2-3-4",
      }),
      ...["NotAllowed", "NotShared", "Missing", "Unreadable", "TooMany", "Changed", "Busy"].map(
        (problem) => tag("Failed", { problem }),
      ),
    ].map((reply) => ({ requestId, reply })),
  ),
  ReportFolder: rpc(
    [tag("Created"), tag("AlreadyThere"), tag("Failed", { message })].map((outcome) => ({
      requestId,
      outcome,
    })),
  ),
  ReportT3Projects: rpc(
    [
      tag("Projects", {
        projects: [
          {
            icon: tag("Lucide", { name: "apple", color: "green" }),
            ownSettings: {
              scripts: ["Prune"],
              defaultModel: true,
              newThreads: false,
              others: 1,
            },
          },
          { icon: tag("Picture", { hash: "a".repeat(64) }), ownSettings: null },
          { icon: tag("Other", { description: "/fixture/icon.png" }), ownSettings: null },
          { icon: null, ownSettings: null },
          {
            folder: { path, requestedPath: null },
            addedFolders: [{ path: worktree, requestedPath: worktree }],
            archived: true,
            unfinished: false,
            icon: null,
            ownSettings: null,
          },
        ].map((project) => ({
          id,
          title: "Orchard",
          folder: { path, requestedPath: path },
          addedFolders: [{ path: worktree, requestedPath: null }],
          archived: false,
          unfinished: true,
          ...project,
        })),
      }),
      tag("Changed", {
        results: [
          {
            id,
            problem: null,
            leftovers: ["Archived", "Unfinished", "ProjectChanged", "Refused"].map((outcome) => ({
              id: secondId,
              outcome,
            })),
          },
          ...[
            tag("ProjectChanged"),
            tag("FolderUnavailable", { path }),
            tag("InvalidPicture"),
            tag("PictureNotSaved"),
            tag("Refused", { detail: message }),
            tag("Refused", { detail: null }),
          ].map((problem) => ({ id, problem, leftovers: [] })),
        ],
        stopped: null,
      }),
      ...[
        "NotAllowed",
        "NotInstalled",
        "NotRunning",
        "NoLocalAddress",
        "Unrecognised",
        "VersionMismatch",
        "TooLarge",
        "TooSlow",
        "Failed",
      ].flatMap((reason) => [
        tag("Changed", { results: [], stopped: reason }),
        tag("Unavailable", { reason }),
      ]),
    ].map((reply) => ({ requestId, reply })),
  ),
  ReportUsage: rpc([
    {
      readyToMeasureDisk: true,
      usage: {
        cpuUsedShare: 0.375,
        disks: [
          {
            name: "/",
            holdsHome: true,
            totalBytes: 100,
            freeBytes: 50,
            purgeableBytes: 10,
            thinPool: "crates",
          },
          { name: "crates", holdsHome: false, totalBytes: 400, freeBytes: 20, purgeableBytes: 0 },
        ],
        memoryUsedBytes: 300,
        loadAverage: [1.25, 0.5, 0.25],
        networkSpeed: { receivedBytesPerSecond: 1_250_000, sentBytesPerSecond: 48_000 },
        networkLink: { type: "ethernet", bitsPerSecond: 2_500_000_000 },
        cpuCelsius: 52.5,
        gpuUsedShare: 0.25,
        sampledAt: at,
      },
      tailscaleNode: "n292kg92CNTRL",
    },
    {
      readyToMeasureDisk: false,
      usage: {
        cpuUsedShare: null,
        disks: [],
        memoryUsedBytes: null,
        sampledAt: at,
      },
    },
  ]),
  ReportContainerLogs: rpc([
    {
      requestId,
      page: {
        entries: [{ at, stderr: false, text: "hello" }],
        limited: false,
        running: true,
        problem: null,
      },
    },
    ...["Denied", "Missing", "Unavailable", "Busy", "Timeout", "Invalid"].map((problem) => ({
      requestId,
      page: { entries: [], limited: false, running: false, problem },
    })),
  ]),
  ReportContainerControl: rpc([
    { requestId, result: { changed: [], problem: null, review: serviceReview } },
    { requestId, result: { changed: ["web"], problem: "No reply", unconfirmed: 1 } },
    { requestId, result: { changed: ["web"], problem: null } },
    { requestId, result: { changed: [], problem: "Changed" } },
  ]),
  ReportContainers: rpc([
    {
      reading: {
        _tag: "Ready",
        inventory: {
          checkingUpdates: true,
          containers: [
            "available",
            "current",
            "pinned",
            "unverified",
            "local",
            "signIn",
            "rateLimited",
            "unavailable",
          ].map((status, i) => ({
            replacement: ["updating", "previous", "failed", "blocked"][i % 4],
            id: `c${i}`,
            name: "web",
            image: "example:1",
            imageId: "i",
            created: 1,
            state: "running",
            health: null,
            project: null,
            service: null,
            ports: [],
            volumes: [],
            networks: [],
            update: { status, checkedAt: at, managedBy: i === 0 ? "Arcane" : null },
          })),
          images: [],
          networks: [],
          volumes: [],
        },
      },
    },
    {
      reading: {
        _tag: "Ready",
        inventory: {
          imageBytes: 42,
          containers: [
            {
              id: "c",
              name: "web",
              oneOff: true,
              image: "example:1",
              imageId: "i",
              protected: true,
              created: 1,
              state: "running",
              health: "healthy",
              project: "app",
              service: "web",
              ports: ["8080 → 80/tcp"],
              volumes: ["files"],
              networks: ["app_default"],
            },
            {
              id: "s",
              name: "solo",
              stoppedAt: at,
              size: 12,
              image: "example:1",
              imageId: "i",
              protected: true,
              created: 1,
              state: "exited",
              exitCode: 0,
              health: null,
              project: null,
              service: null,
              ports: [],
              volumes: [],
              networks: [],
            },
          ],
          images: [
            { id: "i", tags: ["example:1"], created: 1, size: 30, origin: "registry" },
            { id: "j", tags: null, created: -62135596800, size: 20, held: true, origin: "built" },
          ],
          volumes: [{ name: "files", driver: "local", createdAt: at, size: 55 }],
          networks: [{ id: "n", name: "app_default", driver: "bridge" }],
        },
      },
    },
    { reading: { _tag: "Missing" } },
    { reading: { _tag: "Unavailable" } },
    { reading: { _tag: "Denied" } },
    { reading: { _tag: "Remote" } },
    { reading: { _tag: "TooLarge" } },
  ]),
  ReportLiveUsage: rpc([
    {
      usage: {
        cpuUsedShare: 0.375,
        memoryUsedBytes: 300,
        loadAverage: [1.25, 0.5, 0.25],
        networkSpeed: { receivedBytesPerSecond: 1_250_000, sentBytesPerSecond: 48_000 },
        cpuCelsius: 52.5,
        gpuUsedShare: 0.25,
      },
    },
    { usage: { cpuUsedShare: null, memoryUsedBytes: null } },
  ]),
  ReportPackageCaches: rpc([
    {
      requestId: "fixture",
      result: {
        _tag: "Measured",
        caches: [
          {
            tool: "pnpm",
            version: "12.30.1",
            path: "/fixture/store/v11",
            otherPaths: ["/fixture/cache/pnpm", "/fixture/pnpm/package-manager-store"],
            bytes: 8192,
            stamp: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
          {
            tool: "go",
            version: "go1.26.8",
            path: "/fixture/go-build",
            otherPaths: [],
            bytes: 8192,
            stamp: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        ],
      },
    },
    {
      requestId: "fixture",
      result: {
        _tag: "Measured",
        caches: [
          {
            tool: "pnpm",
            version: "12.29.0",
            path: "/fixture/store/v11",
            otherPaths: ["/fixture/cache/pnpm", "/fixture/pnpm/package-manager-store"],
            bytes: 8192,
            stamp: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            blocked:
              "Run pnpm install in /fixture/plum to register it with this store, then scan again.",
          },
        ],
      },
    },
    { requestId: "fixture", result: { _tag: "Cleaned" } },
    { requestId: "fixture", result: { _tag: "Cleaned", nowBytes: 1024 } },
    { requestId: "fixture", result: { _tag: "Skipped", message: "Busy", nowBytes: 8192 } },
    { requestId: "fixture", result: { _tag: "Skipped", message: "Busy" } },
    { requestId: "fixture", result: { _tag: "Failed", message: "Failed" } },
  ]),
  ReportDiskUse: rpc([
    { requestId, result: tag("Measured", { use: diskUse }) },
    { requestId, result: tag("Measured", { use: diskUseWithLargeItems }) },
    { requestId, result: tag("Failed", { message }) },
  ]),
  ReportInspection: rpc([
    { requestId, result: tag("SharedArchive", { share: secondId, review: sharedReview }) },
    { requestId, result: tag("SharedArchive", { share: secondId, review: null }) },
    { requestId, result: tag("BorrowingClones", { clones: { items: [path], total: 1 } }) },
    ...inspectionCases.map((fields) => ({
      requestId,
      result: tag("Inspected", { inspection: { ...inspection, ...fields } }),
    })),
    { requestId, result: tag("WorktreeInspected", { inspection: worktreeInspection }) },
    {
      requestId,
      result: tag("WorktreeInspected", {
        inspection: {
          fingerprint,
          path: worktree,
          sha: null,
          branch,
          locked: null,
          missing: { parentMissing: true },
          changedFiles: 0,
          untrackedFiles: 0,
          unreachableCommits: 0,
          nestedRepository: path,
          ignored: capped(),
          caches: [],
          names: { changed: capped(), untracked: capped() },
        },
      }),
    },
    { requestId, result: tag("Failed", { message }) },
  ]),
  ReportSessions: rpc([
    {
      counts: [
        { tool: "deepseek", found: 1, collected: 1 },
        { tool: "grok-build", found: 1, collected: 1 },
        { tool: "pi", found: 1, collected: 1 },
        { tool: "opencode", found: 1, collected: 1 },
        { tool: "kimi-code", found: 1, collected: 1 },
        { tool: "antigravity", found: 1, collected: 1 },
        { tool: "zcode", found: 1, collected: 1 },
        { tool: "codex", found: 3, collected: 2 },
        { tool: "claude-code", found: 0, collected: 0 },
      ],
    },
  ]),
  ReportSessionTitles: rpc([
    ...historyTools.map((tool) => ({ tool, titles: [{ session: id, title: "Prune the pears" }] })),
    { tool: "pi", titles: [{ session: id, title: null }] },
  ]),
  ReportMissingSessions: rpc(
    [
      ...historyTools.map((tool) => ({ tool, missing: [] })),
      {
        tool: "claude-code",
        missing: [
          { session: id, subagent: null },
          { session: id, subagent: "fixture" },
        ],
      },
    ],
    [
      { awaited: [] },
      {
        awaited: [
          { session: id, subagent: null },
          { session: id, subagent: "fixture" },
        ],
      },
    ],
  ),
  ReportLimits: rpc(
    [
      {
        homes: [
          tag("Read", {
            tool: "codex",
            home: "/fixture/.codex",
            account: "fixture",
            plan: "pro",
            windows: [
              { minutes: 300, name: null, usedPercent: 12.5, resetsAt: at },
              { minutes: null, name: "Fixture", usedPercent: 0.5, resetsAt: null },
            ],
            credits: { balance: 12.5, unlimited: false, paying: true },
            resets: [
              { count: 1, name: "Fixture", expiresAt: at },
              { count: 2, name: null, expiresAt: null },
            ],
          }),
          tag("Read", {
            tool: "codex",
            home: "/fixture/.codex-work",
            account: null,
            plan: null,
            windows: [weekly],
            credits: { balance: null, unlimited: true, paying: false },
            resets: [],
          }),
          tag("Read", {
            tool: "claude-code",
            home: "/fixture/.claude",
            account: null,
            plan: null,
            windows: [weekly],
            payAsYouGo: { used: 12.5, limit: 50.5, currency: "AUD" },
          }),
          tag("Read", {
            tool: "grok-build",
            home: "/fixture/.grok",
            account: "fixture",
            plan: "Fixture",
            windows: [weekly],
            payAsYouGo: { used: 0.5, limit: null, currency: "USD" },
          }),
          tag("Read", {
            tool: "antigravity",
            home: "/fixture/.gemini/antigravity-cli",
            account: "fixture",
            plan: null,
            windows: [weekly],
            checkedAt: at,
          }),
          ...(["claude-code", "codex", "grok-build", "antigravity"] as const).flatMap((tool) =>
            (["Unchanged", "NoLimits", "Failed"] as const).map((outcome) =>
              tag(outcome, { tool, home: `/fixture/${outcome}` }),
            ),
          ),
        ],
      },
    ],
    [tag("Read", { home: 2 }), tag("Wait", { seconds: 600 })],
  ),
  ReportCodingAgents: rpc([
    {
      programs: [
        ...historyTools.map((tool) => tag("Installed", { tool, version })),
        tag("Installed", { tool: "codex", version: null }),
        ...historyTools.map((tool) => tag("NotInstalled", { tool })),
      ],
    },
  ]),
  ReadSkillList: rpc(
    [{}],
    [
      null,
      {
        version: 3,
        checksum: "a".repeat(64),
        items: [
          {
            name: "prune",
            checksum: "b".repeat(64),
            files: [
              { path: "SKILL.md", checksum: "c".repeat(64), size: 42, executable: false },
              { path: "scripts/cut.sh", checksum: "d".repeat(64), size: 10, executable: true },
            ],
          },
          {
            name: "AGENTS.md",
            checksum: "e".repeat(64),
            files: [{ path: "AGENTS.md", checksum: "f".repeat(64), size: 7, executable: false }],
          },
          {
            name: "CLAUDE.md",
            checksum: "e".repeat(64),
            files: [{ path: "CLAUDE.md", checksum: "f".repeat(64), size: 7, executable: false }],
          },
        ],
      },
    ],
  ),
  ReadSkillContents: rpc([{ checksum: "c".repeat(64), offset: 262_144 }], [null, "QmUga2luZA=="]),
  ReportSkills: rpc([
    {
      report: {
        version: 3,
        checksum: "a".repeat(64),
        items: [
          {
            name: "AGENTS.md",
            installed: "e".repeat(64),
            state: tag("Installed"),
            extras: [],
            unlinked: ["~/.codex/AGENTS.md"],
          },
          {
            name: "CLAUDE.md",
            installed: null,
            state: tag("InTheWay", { paths: ["~/.claude/CLAUDE.md"] }),
            extras: [],
            unlinked: [],
          },
          {
            name: "prune",
            installed: "b".repeat(64),
            state: tag("Edited", { files: ["SKILL.md"] }),
            extras: ["notes.txt"],
            unlinked: [],
          },
          {
            name: "graft",
            installed: null,
            state: tag("Failed", { message }),
            extras: [],
            unlinked: ["~/.claude/skills/graft"],
          },
        ],
        overrides: ["~/.codex/AGENTS.override.md"],
      },
    },
  ]),
  ReportT3Code: rpc(
    [
      { version: null },
      { version: "0.1.18-nightly.1" },
      {
        version: "0.1.18",
        answer: tag("Read", {
          thread: "mcp:fixture",
          title: "Fixture",
          link: "https://app.t3.codes/threads/fixture/mcp%3Afixture",
        }),
      },
      {
        version: "0.1.18",
        answer: tag("Read", { thread: "fixture", title: "Fixture", link: null }),
      },
      { version: "0.1.18", answer: tag("Missing", { thread: "fixture" }) },
      { version: "0.1.18", answer: tag("Failed", { thread: "fixture" }) },
    ],
    [
      tag("Read", { thread: "mcp:fixture", sessions: keys.map(({ tool }) => ({ tool, session })) }),
      tag("Wait", { seconds: 60 }),
    ],
  ),
  HistoryPositions: rpc(
    [
      { version: 4, tool: "deepseek", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "grok-build", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "pi", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "opencode", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "kimi-code", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "antigravity", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "zcode", sessions: [{ session, subagent: null }] },
      { version: 4, tool: "codex", sessions: [{ session, subagent: null }] },
      {
        version: 4,
        tool: "claude-code",
        sessions: [
          { session, subagent: "a1b2c3" },
          { session, subagent: null },
        ],
      },
    ],
    [
      tag("Positions", { positions: [start, checkpoint, null] }),
      tag("Positions", { positions: [checkpoint, null], activity: [activityPosition, null] }),
      tag("Positions", { positions: [checkpoint], activity: [activityPosition], events: 2 }),
      tag("Positions", { positions: [checkpoint], activity: [activityPosition], events: 3 }),
      tag("Denied"),
      tag("Unavailable"),
    ],
  ),
  HistoryBatch: rpc(
    keys.flatMap((key) => [
      ...origins.map((origin) =>
        tag("Start", {
          ...key,
          target: 2,
          origin,
          pieces: [
            '{"at":null,"body":"/fixture/repo","kind":"session","model":null,"turn":null}\n',
          ],
        }),
      ),
      tag("Continue", {
        ...key,
        target: 2,
        position: checkpoint,
        pieces: ['{"at":null,"body":"fixture","kind":"user","model":null,"turn":null}\n'],
      }),
    ]),
    replies(complete),
  ),
  HistoryActivity: rpc(
    keys.map((key) => ({
      ...key,
      transcript: complete,
      from: { reader: 1, events: 0, rows: 0, chain: "" },
      to: activityPosition,
      rows: activity[key.tool],
    })),
    [
      tag("Position", { position: activityPosition }),
      tag("Held"),
      tag("Denied"),
      tag("Unavailable"),
    ],
  ),
  ReadMenuBar: rpc(
    [{ refresh: true }, { refresh: false }],
    [
      { dashboard: null, alerts: [], resets: [], limits: [], linkedMachines: [] },
      {
        dashboard: "https://fleetfrog.example.com",
        alerts: [],
        resets: [
          ["codex", "scheduled"],
          ["claude-code", "early"],
          ["grok-build", "saved"],
          ["antigravity", "unknown"],
        ].map(([tool, kind]) => ({
          id: "5c0e8f8a-3a0b-4a6e-8a8e-0d1b7f1f9c22",
          tool,
          kind,
          limits: ["Week"],
          everyLimit: true,
          nextResetAt: null,
        })),
        limits: ["codex", "claude-code", "grok-build", "antigravity"].map((tool) => ({
          tool,
          plan: null,
          readAt: at,
          checking: false,
          windows: [{ minutes: null, model: null, usedPercent: 99.5, resetsAt: null, pace: null }],
        })),
        linkedMachines: ["Orchard", "Pond"],
      },
      {
        dashboard: "https://fleetfrog.example.com",
        alerts: [
          {
            id: "3a6f1c52-7d0e-4b43-9a55-1f2f0b6f8d10",
            title: "Orchard's disk is nearly full",
            detail: "96% full, with 310 GB free.",
            path: "/fleet/orchard",
          },
        ],
        resets: [
          {
            id: "8d5a2c4e-6f13-4f0a-9d2b-7e4c1b3a5f60",
            tool: "claude-code",
            accountNumber: 2,
            kind: "early",
            limits: ["Week", "Fable"],
            everyLimit: false,
            nextResetAt: at,
          },
        ],
        limits: [
          {
            tool: "codex",
            plan: "ChatGPT Pro 200",
            readAt: at,
            checking: true,
            windows: [ahead, behind, { ...behind, resetsAt: null, pace: null }],
          },
          { tool: "codex", plan: null, readAt: at, checking: false, windows: [behind, ahead] },
        ],
        linkedMachines: ["Orchard"],
      },
    ],
  ),
  Heartbeat: rpc([null]),
  TargetVersion: rpc(
    [null],
    [{ version }],
    [tag("Unauthorised"), tag("AgentReleasePending", { message })],
  ),
  ReportUpdateFailure: rpc([
    { version, message },
    { version, message, rolledBack: true },
  ]),
};
