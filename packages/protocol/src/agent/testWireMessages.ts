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
const tiers = ["git", "cleanup", "update", "t3code"];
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
  versions: { node: null, git: "2.0.0" },
};

const machines = [
  ...["server", "cloud", "linux", "desktop", "laptop", "mac-mini", "mac-studio"].map((kind) => ({
    ...machine,
    platform: kind.startsWith("mac-") ? "darwin" : "linux",
    githubCli: tag("Available", { login: "fixture" }),
    system: {
      ...system,
      model: { name: "fixture", detail: null },
      kind,
      hypervisor: kind === "cloud" ? "fixture" : null,
    },
  })),
  {
    ...machine,
    platform: "linux",
    githubCli: tag("Unavailable", { reason: "missing" }),
    system: { ...system, model: null, kind: null, hypervisor: null },
  },
];

const targets = [
  tag("Branch", { path, ref: "refs/fixture/branch" }),
  tag("Stash", { path, ref: "refs/fixture/stash" }),
  tag("Checkout", { id }),
];

const actions = ["Fetch", "Pull", "Stash", "Discard", "Archive", "Unarchive"]
  .map((name) => tag(name, { path }))
  .concat([
    tag("Clone", { url, destination: path }),
    tag("Switch", { path, branch, stashChanges: true, discardChanges: false }),
    tag("DeleteBranches", { path, branches: [{ name: branch, sha }] }),
    tag("RemoveWorktree", { path, worktree, fingerprint, discardChanges: true }),
    tag("DropStashes", { path, stashes: [{ index: 1, sha }] }),
    tag("Trash", { path, fingerprint, removeCaches: true }),
    tag("Delete", { path, fingerprint, discardUniqueWork: true }),
    ...["Restore", "Purge"].flatMap((name) => targets.map((target) => tag(name, { target }))),
  ]);

const run = (request: WireFields) => tag("RunAction", { runId, request });

const capabilities = {
  actions: [...new Set(actions.map((action) => action._tag))],
  allowedTiers: tiers,
  policyReadable: true,
  createsFolders: true,
  updatesItself: true,
  updatesT3Code: true,
  updatesT3CodeApp: false,
};

const configuration = {
  discoveryRoots: ["/fixture"],
  schedule: { statusSeconds: 10, discoverySeconds: 600, githubSeconds: 300 },
};

const stream = [
  tag("Configure", { ...configuration, archiveFolder: null, t3Code: null }),
  tag("Configure", {
    ...configuration,
    archiveFolder: "/fixture/archive",
    t3Code: { discoverProjects: true, projectIcons: false },
  }),
  tag("Refresh"),
  ...actions.map(run),
  tag("CancelAction", { runId }),
  tag("CreateFolder", { requestId, path }),
  tag("Inspect", { requestId, path, worktree: null }),
  tag("Inspect", { requestId, path, worktree }),
  tag("Update", { version }),
  tag("UpdateT3Code", { version }),
];

const Pair = rpc(
  machines.map((info) => ({ code: "fixture", info, suggestedRoots: ["/fixture"] })),
  [{ machineId: id, token: "synthetic" }],
  [tag("InvalidPairingCode")],
);

const Connect = {
  ...rpc(machines.map((info) => ({ info, capabilities }))),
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
  operation: "cherry-pick",
  stashes: capped({ index: 1, message: "fixture", sha }),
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
  placement: tag("Projects"),
  status: tag("Read", { git: fullGit }),
  github: { ...github, mergedPullRequests: [{ number: 2, url, branch, sha }] },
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

const changedFiles = fileStates.map((state) => ({
  path: "new",
  originalPath: "old",
  staged: state,
  unstaged: state,
}));

const checkouts = [
  full,
  other,
  ...operations.map((operation) => ({
    ...full,
    status: tag("Read", {
      git: {
        ...fullGit,
        head: operation === "merge" ? tag("Detached") : tag("Unborn", { name: branch }),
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

const schema = { migration: 1, name: "fixture" };
const server = { version, startedAt: at, port: 1234 };

const t3 = (reading: WireFields, fields: WireFields = {}) =>
  tag("T3Code", { status: { database: "/fixture/db", reading, ...fields } });

const iconColors = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
];

const icons = [
  tag("Image", { id }),
  tag("Emoji", { emoji: "x" }),
  ...iconColors.flatMap((color) => [
    tag("Lucide", { name: "folder", color }),
    tag("Monogram", { text: "A", color }),
  ]),
];

const projects = icons.map((icon, n) => ({
  id: String(n),
  title: "fixture",
  path,
  icon,
  autoPull: false,
  updatedAt: at,
}));

const threads = ["Working", "Waiting", "Idle"].map((state, n) => ({
  id: String(n),
  projectId: "0",
  title: "fixture",
  path,
  worktree: false,
  state,
  archived: false,
  updatedAt: at,
}));

const reported = (report: unknown) => ({ report });

const Report = rpc(
  [
    tag("Discovery", {
      checkouts,
      roots: ["Folder", "Missing", "NotFolder"].map((status) => ({ path, status })),
      completedAt: at,
    }),
    tag("Status", {
      changed: checkouts,
      removedPaths: [path],
      completedAt: at,
    }),
    tag("Trash", {
      items: [
        { ...trash, worktrees: [{ originalPath: worktree, trashedPath: "/fixture/trash" }] },
        { ...trash, id: secondId, identity: rootIdentity, worktrees: [] },
      ],
    }),
    t3(tag("NotFound"), { server: null, providers: [] }),
    t3(tag("Unreadable", { message, schema }), { server: null, providers: [] }),
    t3(tag("Read", { schema, projects, threads, threadCount: 3, unreadRecords: 0 }), {
      server: { ...server, serviceManaged: true },
      providers: [{ name: "fixture", version, latestVersion: null, ready: true, signedIn: false }],
    }),
    tag("ProjectIcons", { icons: [{ id, mediaType: "image/png", base64: "AA==" }] }),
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
  "ChangedSinceInspection",
  "UniqueWork",
  "AgentOutdated",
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
  tag("Archived", { path, worktrees: moved }),
  tag("Unarchived", { path, worktrees: moved }),
  tag("WorktreeRemoved", { ...counts, deletedIgnored: 1 }),
  tag("StashesDropped", { stashes: 2, missing: 1 }),
  tag("Trashed", { freedBytes: 10 }),
  tag("Deleted"),
  tag("Restored", { path, branch: null }),
  tag("Restored", { path: null, branch }),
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

const inspection = {
  ...basics,
  sizeBytes: 200,
  unpushedBranches: [{ name: branch, commits: 1 }],
  unpushedCommits: 1,
  unpushedTags: 0,
  submodules: 0,
  stashes: 0,
  linkedWorktrees: 1,
};

const inspectionCases = [
  ...operations.map((operation) => ({ operation, remote: tag("Fetched") })),
  { operation: null, remote: tag("NoRemote") },
  { operation: null, remote: tag("Unreachable", { message }) },
];

const worktreeInspection = {
  ...basics,
  path: worktree,
  branch: null,
  locked: "fixture lock",
  missing: null,
  unreachableCommits: 1,
};

const source = id;
const start = { pieces: 0, chain: "" };

const checkpoint = {
  pieces: 1,
  chain: "3462980d024dff16fd6a6b54cfe4fc5ed131d2c98f67a6a49c7b135a99ea4ea6",
};

const complete = {
  pieces: 2,
  chain: "4aa228aa91c37875c074078a286853ba90261cf536a373e787f15f7be2f934a6",
};

const session = "00000000-0000-4000-8000-000000000002";

const keys = [
  { version: 2, source, session },
  { version: 3, tool: "claude-code", source, session },
];

const replies = (position: WireFields) => [
  tag("Position", { position }),
  tag("Position", { position: checkpoint }),
  tag("Held"),
  tag("Denied"),
  tag("Unavailable"),
];

const grant = {
  owner: id,
  account: "fixture",
  project: id,
  folder: path,
  conflicts: [worktree],
};

export const wireMessages = {
  Pair,
  Connect,
  Report,
  Advertise: rpc([{ capabilities }]),
  ReportAction,
  ReportFolder: rpc(
    [tag("Created"), tag("AlreadyThere"), tag("Failed", { message })].map((outcome) => ({
      requestId,
      outcome,
    })),
  ),
  ReportUsage: rpc([
    {
      usage: {
        disk: { totalBytes: 100, freeBytes: 50, purgeableBytes: 10 },
        memoryUsedBytes: 300,
        loadAverage: [1.25, 0.5, 0.25],
        sampledAt: at,
      },
    },
  ]),
  ReportInspection: rpc([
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
          branch,
          locked: null,
          missing: { parentMissing: true },
          changedFiles: 0,
          untrackedFiles: 0,
          unreachableCommits: 0,
          ignored: capped(),
          caches: [],
        },
      }),
    },
    { requestId, result: tag("Failed", { message }) },
  ]),
  HistorySource: rpc(
    [{ source, version: 3 }],
    [{ ...grant, tool: "codex" }, { ...grant, tool: "claude-code" }, null, tag("Unavailable")],
  ),
  HistoryPosition: rpc(keys, replies(start)),
  HistoryBatch: rpc(
    keys.flatMap((key) => [
      {
        ...key,
        target: 1,
        position: start,
        pieces: ['{"at":null,"body":"/fixture/repo","kind":"session","model":null,"turn":null}\n'],
      },
      {
        ...key,
        target: 2,
        position: checkpoint,
        pieces: ['{"at":null,"body":"fixture","kind":"user","model":null,"turn":null}\n'],
      },
    ]),
    replies(complete),
  ),
  Heartbeat: rpc([null]),
  TargetVersion: rpc([null], [{ version }]),
  ReportUpdateFailure: rpc([{ version, message }]),
  ReportT3CodeUpdate: rpc(
    [tag("Updated"), tag("Failed", { message })].map((outcome) => ({ version, outcome })),
  ),
};
