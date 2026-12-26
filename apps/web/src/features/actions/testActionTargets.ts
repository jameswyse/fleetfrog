import { DateTime } from "effect";

import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type {
  Checkout,
  GitStatus,
  LocalBranch,
  Upstream,
} from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet, RepositoryMachine } from "../repositories/repositoryFleet.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const none = { items: [], total: 0 };

export const machine: RepositoryMachine = {
  id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000000"),
  info: {
    hostname: "studio",
    prettyName: null,
    platform: "darwin",
    homeDirectory: "/Users/dev",
    agentVersion: "0.0.0",
    agentRuntime: "rust",
    githubCli: { _tag: "Unavailable", reason: "" },
    system: null,
  },
  customName: null,
  customIcon: null,
  groupId: null,
  connection: {
    _tag: "Online",
    since: at("2026-09-01T00:00:00Z"),
    capabilities: {
      allowedTiers: ["git", "cleanup"],
      policyReadable: true,
      updatesItself: false,
    },
  },
  discoveryRoots: [
    { path: "/work", status: "Folder" },
    { path: "/src", status: "Folder" },
  ],
  archiveFolder: null,
  archiveFolderStatus: null,
  lastDiscoveryAt: null,
  lastStatusAt: null,
  pairedAt: at("2026-09-01T00:00:00Z"),
  usage: null,
  diskFigure: { _tag: "AllDisks" },
  update: null,
  purpose: null,
  links: [],
  features: { repositories: true, sessions: true },
  sessionCollection: [],
  t3CodeVersion: null,
  codingAgents: null,
  tailscale: null,
  trash: [],
};

function branch(
  name: string,
  options: {
    readonly committedAt?: string;
    readonly tip?: {
      readonly sha?: string;
      readonly merged?: boolean;
      readonly pushed?: boolean;
      readonly localCommits?: number;
    };
    readonly upstream?: Upstream | null;
  } = {},
): LocalBranch {
  const tip = {
    sha: options.tip?.sha ?? `${name}-sha`,
    subject: "Work",
    committedAt: at(options.committedAt ?? "2026-01-01T00:00:00Z"),
    merged: options.tip?.merged ?? false,
    pushed: options.tip?.pushed ?? options.tip?.merged ?? false,
    localCommits:
      options.tip?.localCommits ??
      (options.tip?.pushed === true || options.tip?.merged === true ? 0 : 2),
  };

  return { name, upstream: options.upstream ?? null, tip };
}

export const current = branch("current", { committedAt: "2026-09-01T00:00:00Z" });

const branches = [
  current,
  branch("main", { committedAt: "2026-01-01T00:00:00Z", tip: { merged: true } }),
  branch("behind", {
    committedAt: "2026-02-01T00:00:00Z",
    tip: { pushed: true },
    upstream: { name: "origin/behind", ahead: 2, behind: 1, gone: false },
  }),
  branch("local", {
    committedAt: "2026-03-01T00:00:00Z",
    tip: { pushed: false, localCommits: 2 },
  }),
  branch("feature", {
    committedAt: "2026-02-15T00:00:00Z",
    tip: { pushed: true },
  }),
  branch("orphan", {
    committedAt: "2026-01-15T00:00:00Z",
    tip: { pushed: true },
  }),
];

export const mainGit: GitStatus = {
  head: { _tag: "Branch", name: "current", upstream: null },
  operation: null,
  lastCommit: null,
  changed: none,
  untracked: none,
  stashes: none,
  branches: { items: branches, total: branches.length },
  defaultBranch: "main",
  deletedBranches: none,
  droppedStashes: none,
  worktrees: [
    { path: "/home/dev/Projects/shop-feature", branch: "feature", state: "Present" },
    { path: "/home/dev/Projects/shop-orphan", branch: "orphan", state: "Present" },
  ],
  lastFetchedAt: null,
};

export function checkoutWith(
  git: GitStatus,
  path = "/home/dev/Projects/shop",
  worktree: Checkout["worktree"] = { _tag: "Main" },
): Checkout {
  return {
    path,
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    originUrl: null,
    directoryName: path.split("/").at(-1) ?? "shop",
    worktree,
    placement: { _tag: "Repositories" },
    status: { _tag: "Read", git },
    github: {
      defaultBranch: "main",
      remoteSha: "main-sha",
      trackingSha: "main-sha",
      pullRequests: [],
      mergedPullRequests: [],
      checkedAt: at("2026-09-26T00:00:00Z"),
    },
    scannedAt: at("2026-09-26T00:00:00Z"),
  };
}

export const checkout = checkoutWith(mainGit);

export const featureCheckout = checkoutWith(
  { ...mainGit, head: { _tag: "Branch", name: "feature", upstream: null }, worktrees: [] },
  "/home/dev/Projects/shop-feature",
  { _tag: "Linked", mainPath: checkout.path },
);

export const repository: Repository = {
  key: RepositoryKey.make("remote:github.com/acme/shop"),
  identity: checkout.identity,
  name: "shop",
  label: "shop",
  checkouts: [
    { machineId: machine.id, checkout },
    { machineId: machine.id, checkout: featureCheckout },
  ],
};

export const target = { repository, machine, checkout, git: mainGit };

export const fleet: RepositoryFleet = {
  hubVersion: "1.0.0",
  hubCommit: null,
  newerVersion: null,
  failedBackup: null,
  rejectedGithubOwners: [],
  githubTokenExpiries: [],
  tailscaleFailure: null,
  groups: [],
  machines: [machine],
  repositories: [repository],
  archive: [],
  polling: defaultPollingSettings,
  cleanup: defaultCleanupSettings,
  automation: defaultAutomationSettings,
  prices: [],
};
