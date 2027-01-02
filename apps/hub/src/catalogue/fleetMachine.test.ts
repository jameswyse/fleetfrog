import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { fleetMachine } from "./fleetMachine.ts";

import type { MachineRecord } from "../machines/machineStore.ts";

const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

const record: MachineRecord = {
  id: MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01"),
  info: {
    hostname: "laptop",
    prettyName: null,
    platform: "linux",
    homeDirectory: "/home/dev",
    agentVersion: "0.0.0",
    agentRuntime: "node",
    githubCli: { _tag: "Unavailable", reason: "not installed" },
    system: null,
  },
  customName: null,
  sshName: null,
  customIcon: null,
  groupId: null,
  discoveryRoots: ["~/Projects", "~/Code"],
  rootStatuses: [{ path: "~/Projects", status: "Folder" }],
  usage: null,
  includeInFleetStats: true,
  diskFigure: { _tag: "AllDisks" },
  archiveFolder: null,
  trash: [],
  pairedAt: at,
  lastSeenAt: at,
  lastDiscoveryAt: null,
  lastStatusAt: null,
  purpose: null,
  links: [],
  features: { repositories: true, sessions: true },
  chosenFeatures: { repositories: true, sessions: true },
  allowsRepositories: true,
  allowsT3Projects: null,
  allowsSkills: null,
  libraryFolders: null,
  sessionCollection: [],
  t3CodeVersion: null,
  codingAgents: null,
  update: null,
  tailscaleNode: null,
};

test("pairs each configured discovery folder with what the agent last found there", () => {
  assert.deepEqual(fleetMachine(record, undefined, new Map()).discoveryRoots, [
    { path: "~/Projects", status: "Folder" },
    { path: "~/Code", status: null },
  ]);
});

test("an offline machine shows when it was last seen and an online one its session, without the group it's linked in", () => {
  const capabilities = {
    allowedTiers: ["git" as const],
    policyReadable: true,
    updatesItself: false,
  };

  assert.deepEqual(fleetMachine(record, undefined, new Map()).connection, {
    _tag: "Offline",
    lastSeenAt: at,
  });
  assert.deepEqual(
    fleetMachine(
      record,
      {
        since: at,
        lastHeartbeatAt: 0,
        sessionId: "session",
        capabilities: { ...capabilities, linkGroup: "group" },
      },
      new Map(),
    ).connection,
    { _tag: "Online", since: at, capabilities },
  );
});
