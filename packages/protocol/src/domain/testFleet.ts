import { DateTime } from "effect";

import { defaultAutomationSettings } from "./automation.ts";
import { defaultCleanupSettings } from "./cleanup.ts";
import { MachineId } from "./machine.ts";
import { defaultPollingSettings } from "./polling.ts";

import type { FleetParts } from "./buildFleet.ts";
import type { Checkout } from "./checkout.ts";
import type { Machine } from "./fleet.ts";
import type { RepositoryIdentity } from "./repositoryIdentity.ts";

const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

export const laptop = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01");
export const desktop = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a02");

export const testMachine = (id: MachineId, customName: string | null = null): Machine => ({
  id,
  info: {
    hostname: "studio",
    prettyName: null,
    platform: "linux",
    homeDirectory: "/home/dev",
    agentVersion: "0.0.0",
    agentRuntime: "node",
    githubCli: { _tag: "Unavailable", reason: "not installed" },
    system: null,
  },
  customName,
  customIcon: null,
  groupId: null,
  purpose: null,
  links: [],
  features: { repositories: true, sessions: true },
  connection: { _tag: "Offline", lastSeenAt: null },
  discoveryRoots: [],
  usage: null,
  diskFigure: { _tag: "AllDisks" },
  archiveFolder: null,
  archiveFolderStatus: null,
  trash: [],
  update: null,
  pairedAt: at,
  lastDiscoveryAt: null,
  lastStatusAt: null,
  sessionCollection: [],
  t3CodeVersion: null,
  codingAgents: null,
  tailscale: null,
});

export const testCheckout = (
  path: string,
  identity: RepositoryIdentity,
  message = "not read in this test",
): Checkout => ({
  path,
  identity,
  originUrl: null,
  directoryName: path.split("/").at(-1) ?? path,
  worktree: { _tag: "Main" },
  placement: { _tag: "Repositories" },
  status: { _tag: "Failed", message },
  github: null,
  scannedAt: at,
});

export const testFleet = (
  ...members: ReadonlyArray<readonly [machine: Machine, checkouts: ReadonlyArray<Checkout>]>
): FleetParts => ({
  hubVersion: "0.1.0",
  hubCommit: null,
  newerVersion: null,
  failedBackup: null,
  groups: [],
  polling: defaultPollingSettings,
  cleanup: defaultCleanupSettings,
  automation: defaultAutomationSettings,
  prices: [],
  rejectedGithubOwners: [],
  githubTokenExpiries: [],
  tailscaleFailure: null,
  pullRequests: new Map(),
  machines: new Map(
    members.map(([machine, checkouts]) => [
      machine.id,
      { machine, checkouts: new Map(checkouts.map((checkout) => [checkout.path, checkout])) },
    ]),
  ),
});
