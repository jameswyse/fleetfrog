import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { defaultIntegrationSettings } from "@fleetfrog/protocol/domain/t3Code";
import { unknownT3CodeReleases } from "@fleetfrog/protocol/domain/t3CodeUpdate";

import { buildFleet } from "./buildFleet.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { IntegrationSettings, T3CodeProject } from "@fleetfrog/protocol/domain/t3Code";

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
    customKind: null,
    discoveryRoots: ["~/Projects", "~/Code"],
    rootStatuses: [{ path: "~/Projects", status: "Folder" }],
    usage: null,
    archiveFolder: null,
    trash: [],
    t3Code: null,
    pairedAt,
    lastSeenAt: null,
    lastDiscoveryAt: null,
    lastStatusAt: null,
  } satisfies MachineRecord;
}

function checkout(path: string, identity: RepositoryIdentity) {
  return {
    path,
    identity,
    originUrl: null,
    directoryName: path.split("/").at(-1) ?? path,
    worktree: { _tag: "Main" },
    placement: { _tag: "Projects" },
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
      updates: new Map(),
      t3CodeUpdates: new Map(),
      t3CodeReleases: unknownT3CodeReleases,
      online: new Map([
        [
          laptop,
          {
            since: pairedAt,
            sessionId: "session",
            capabilities: {
              actions: ["Fetch"],
              allowedTiers: ["git"],
              policyReadable: true,
              createsFolders: true,
              updatesItself: false,
              updatesT3Code: false,
              updatesT3CodeApp: false,
            },
          },
        ],
      ]),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
      integrations: defaultIntegrationSettings,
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
      updates: new Map(),
      t3CodeUpdates: new Map(),
      t3CodeReleases: unknownT3CodeReleases,
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
      integrations: defaultIntegrationSettings,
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
      updates: new Map(),
      t3CodeUpdates: new Map(),
      t3CodeReleases: unknownT3CodeReleases,
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
      integrations: defaultIntegrationSettings,
    });

    assert.deepEqual(
      fleet.repositories.map(({ name }) => name),
      ["API", "notes"],
    );
  });

  test("labels a repository with its owner only when another shares its name", () => {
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
      ],
      hubVersion: "0.1.0",
      updates: new Map(),
      t3CodeUpdates: new Map(),
      t3CodeReleases: unknownT3CodeReleases,
      online: new Map(),
      polling: defaultPollingSettings,
      cleanup: defaultCleanupSettings,
      integrations: defaultIntegrationSettings,
    });

    assert.deepEqual(
      fleet.repositories.map(({ name, label }) => [name, label]),
      [
        ["dhf", "acme/web/dhf"],
        ["DHF", "airteamaus/DHF"],
        ["dhf", "dhf (abc1234)"],
        ["dhf", "jameswyse/dhf"],
        ["shop", "shop"],
      ],
    );
  });

  describe("with T3 Code", () => {
    const shop: RepositoryIdentity = { _tag: "Remote", host: "github.com", path: "acme/shop" };
    const site: RepositoryIdentity = { _tag: "Remote", host: "github.com", path: "acme/site" };
    const blog: RepositoryIdentity = { _tag: "Remote", host: "github.com", path: "acme/blog" };

    const project = (options: {
      readonly title: string;
      readonly path: string;
      readonly updatedAt: string;
      readonly icon?: T3CodeProject["icon"];
    }) => ({
      id: options.title,
      title: options.title,
      path: options.path,
      icon: options.icon ?? null,
      autoPull: false,
      updatedAt: DateTime.makeUnsafe(options.updatedAt),
    });

    const withProjects = (
      id: MachineId,
      hostname: string,
      projects: ReadonlyArray<T3CodeProject>,
    ) =>
      ({
        ...machine(id, hostname),
        t3Code: {
          database: "/home/dev/.t3/userdata/state.sqlite",
          reading: {
            _tag: "Read",
            schema: { migration: 54, name: "ProjectionThreadsAutoSettleDisabledAt" },
            projects,
            threads: [],
            threadCount: 0,
            unreadRecords: 0,
          },
          server: null,
          providers: [],
        },
      }) satisfies MachineRecord;

    const build = (integrations: IntegrationSettings) =>
      buildFleet({
        machines: [
          withProjects(laptop, "laptop", [
            project({
              title: "Storefront",
              path: "/home/dev/shop",
              updatedAt: "2026-09-03T00:00:00Z",
              icon: { _tag: "Lucide", name: "store", color: "amber" },
            }),
            project({ title: "Blog", path: "/home/dev/site", updatedAt: "2026-09-01T00:00:00Z" }),
          ]),
          withProjects(desktop, "desktop", [
            project({
              title: "Shop",
              path: "/home/dev/code/shop",
              updatedAt: "2026-09-02T00:00:00Z",
            }),
          ]),
        ],
        checkouts: [
          { machineId: laptop, checkout: checkout("/home/dev/shop", shop) },
          { machineId: desktop, checkout: checkout("/home/dev/code/shop", shop) },
          { machineId: laptop, checkout: checkout("/home/dev/site", site) },
          { machineId: laptop, checkout: checkout("/home/dev/blog", blog) },
        ],
        hubVersion: "0.1.0",
        updates: new Map(),
        t3CodeUpdates: new Map(),
        t3CodeReleases: unknownT3CodeReleases,
        online: new Map(),
        polling: defaultPollingSettings,
        cleanup: defaultCleanupSettings,
        integrations,
      });

    test("names each repository after its most recently changed project, keeping names apart", () => {
      const fleet = build(defaultIntegrationSettings);

      assert.deepEqual(
        fleet.repositories.map(({ label, icon }) => [label, icon]),
        [
          ["blog", null],
          ["Blog (site)", null],
          ["Storefront", { _tag: "Lucide", name: "store", color: "amber" }],
        ],
      );
    });

    test("leaves names, icons and machines' readings alone while it's off", () => {
      const fleet = build({
        t3Code: { enabled: false, projectAppearance: true, discoverProjects: true },
      });

      assert.deepEqual(
        fleet.repositories.map(({ label }) => label),
        ["blog", "shop", "site"],
      );
      assert.deepEqual(
        fleet.machines.map(({ t3Code }) => t3Code),
        [null, null],
      );
    });

    test("keeps repository names while project names and icons are turned off", () => {
      const fleet = build({
        t3Code: { enabled: true, projectAppearance: false, discoverProjects: true },
      });

      assert.deepEqual(
        fleet.repositories.map(({ label }) => label),
        ["blog", "shop", "site"],
      );
      assert.equal(
        fleet.machines.every(({ t3Code }) => t3Code !== null),
        true,
      );
    });
  });
});
