import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";

import { buildFleet } from "./buildFleet.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { MachineRecord } from "../machines/machineStore.ts";

const pairedAt = DateTime.makeUnsafe("2026-09-01T00:00:00Z");
const laptop = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01");
const desktop = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a02");

function machine(id: MachineId, hostname: string) {
  return {
    id,
    info: {
      hostname,
      prettyName: null,
      platform: "linux",
      homeDirectory: "/home/dev",
      agentVersion: "0.0.0",
      agentRuntime: "node",
      githubCli: { _tag: "Unavailable", reason: "not installed" },
      system: null,
    },
    customName: null,
    customIcon: null,
    groupId: null,
    discoveryRoots: ["~/Projects", "~/Code"],
    rootStatuses: [{ path: "~/Projects", status: "Folder" }],
    usage: null,
    archiveFolder: null,
    trash: [],
    pairedAt,
    lastSeenAt: null,
    lastDiscoveryAt: null,
    lastStatusAt: null,
    sessionCollection: [],
  } satisfies MachineRecord;
}

function checkout(path: string, identity: RepositoryIdentity) {
  return {
    path,
    identity,
    originUrl: null,
    directoryName: path.split("/").at(-1) ?? path,
    worktree: { _tag: "Main" },
    placement: { _tag: "Repositories" },
    status: { _tag: "Failed", message: "not read in this test" },
    github: null,
    scannedAt: pairedAt,
  } satisfies Checkout;
}

describe("buildFleet", () => {
  test("groups checkouts of the same remote across machines and paths into one repository", () => {
    const shop: RepositoryIdentity = { _tag: "Remote", host: "github.com", path: "acme/shop" };

    const fleet = buildFleet({
      machines: [machine(laptop, "laptop"), machine(desktop, "desktop")],
      checkouts: [
        { machineId: laptop, checkout: checkout("/home/dev/Projects/shop", shop) },
        { machineId: desktop, checkout: checkout("/home/dev/code/shop-api", shop) },
      ],
      hubVersion: "0.1.0",
      groups: [],
      updates: new Map(),
      online: new Map([
        [
          laptop,
          {
            since: pairedAt,
            sessionId: "session",
            capabilities: {
              allowedTiers: ["git"],
              policyReadable: true,
              updatesItself: false,
            },
          },
        ],
      ]),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
    });

    assert.equal(fleet.repositories.length, 1);
    assert.equal(fleet.repositories[0]?.name, "shop");
    assert.deepEqual(
      fleet.repositories[0]?.checkouts.map(({ machineId }) => machineId),
      [laptop, desktop],
    );
    assert.deepEqual(
      fleet.machines.map(({ connection }) => connection._tag),
      ["Online", "Offline"],
    );
  });

  test("pairs each configured discovery folder with what the agent last found there", () => {
    const fleet = buildFleet({
      machines: [machine(laptop, "laptop")],
      checkouts: [],
      hubVersion: "0.1.0",
      groups: [],
      updates: new Map(),
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
    });

    assert.deepEqual(fleet.machines[0]?.discoveryRoots, [
      { path: "~/Projects", status: "Folder" },
      { path: "~/Code", status: null },
    ]);
  });

  test("names local-only repositories after their most common directory and sorts by name", () => {
    const notes: RepositoryIdentity = { _tag: "RootCommit", sha: "abc123" };
    const api: RepositoryIdentity = { _tag: "Remote", host: "gitlab.com", path: "group/sub/API" };

    const fleet = buildFleet({
      machines: [machine(laptop, "laptop"), machine(desktop, "desktop")],
      checkouts: [
        { machineId: laptop, checkout: checkout("/home/dev/notes-old", notes) },
        { machineId: desktop, checkout: checkout("/home/dev/notes", notes) },
        { machineId: laptop, checkout: checkout("/home/dev/src/notes", notes) },
        { machineId: laptop, checkout: checkout("/home/dev/api", api) },
      ],
      hubVersion: "0.1.0",
      groups: [],
      updates: new Map(),
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
    });

    assert.deepEqual(
      fleet.repositories.map(({ name }) => name),
      ["API", "notes"],
    );
  });

  test("adds the owner and then the host only when repository labels would collide", () => {
    const remote = (host: string, path: string) =>
      ({
        _tag: "Remote",
        host,
        path,
      }) satisfies RepositoryIdentity;

    const fleet = buildFleet({
      machines: [machine(laptop, "laptop")],
      checkouts: [
        {
          machineId: laptop,
          checkout: checkout("/home/dev/a", remote("github.com", "jameswyse/dhf")),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/b", remote("github.com", "airteamaus/DHF")),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/c", remote("dev.azure.com", "acme/web/_git/dhf")),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/dhf", { _tag: "RootCommit", sha: "abc1234ff" }),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/shop", remote("github.com", "acme/shop")),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/mirror", remote("github.acme.test", "acme/shop")),
        },
        {
          machineId: laptop,
          checkout: checkout("/home/dev/site", remote("github.com", "acme/site")),
        },
      ],
      hubVersion: "0.1.0",
      groups: [],
      updates: new Map(),
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
    });

    assert.deepEqual(
      fleet.repositories.map(({ name, label }) => [name, label]),
      [
        ["dhf", "acme/web/dhf"],
        ["DHF", "airteamaus/DHF"],
        ["dhf", "dhf (abc1234)"],
        ["dhf", "jameswyse/dhf"],
        ["shop", "github.acme.test/acme/shop"],
        ["shop", "github.com/acme/shop"],
        ["site", "site"],
      ],
    );
  });
});
