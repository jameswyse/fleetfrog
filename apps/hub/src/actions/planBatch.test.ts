import { DateTime, Effect } from "effect";
import { assert, describe, test } from "ubqtest";

import { BatchId, type TargetedRun } from "@fleetfrog/protocol/domain/activity";
import { defaultAutomationSettings } from "@fleetfrog/protocol/domain/automation";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { planBatch } from "./planBatch.ts";

import type { ActionOutcome, AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { BatchPlan } from "./planBatch.ts";

const now = DateTime.makeUnsafe("2026-09-26T00:00:00Z");

const everything: AgentCapabilities = {
  allowedTiers: ["git"],
  policyReadable: true,
  updatesItself: false,
};

function machine(id: string, connection: { readonly capabilities: AgentCapabilities } | "offline") {
  return {
    id: MachineId.make(id),
    info: {
      hostname: id.slice(0, 4),
      prettyName: null,
      platform: "linux",
      homeDirectory: "/home/dev",
      agentVersion: "0.0.0",
      agentRuntime: "node",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: null,
    },
    customName: null,
    customIcon: null,
    groupId: null,
    connection:
      connection === "offline"
        ? { _tag: "Offline", lastSeenAt: null }
        : { _tag: "Online", since: now, capabilities: connection.capabilities },
    discoveryRoots: [{ path: "~/Projects", status: "Folder" }],
    lastDiscoveryAt: now,
    lastStatusAt: now,
    pairedAt: now,
    usage: null,
    includeInFleetStats: true,
    diskFigure: { _tag: "AllDisks" },
    archiveFolder: null,
    archiveFolderStatus: null,
    trash: [],
    update: null,
    purpose: null,
    links: [],
    features: { repositories: true, sessions: true },
    sessionCollection: [],
    t3CodeVersion: null,
    codingAgents: null,
    tailscale: null,
  } satisfies Machine;
}

const online = machine("aaaaaaaa-0000-4000-8000-000000000000", { capabilities: everything });
const offline = machine("bbbbbbbb-0000-4000-8000-000000000000", "offline");

const locked = machine("dddddddd-0000-4000-8000-000000000000", {
  capabilities: {
    allowedTiers: [],
    policyReadable: true,
    updatesItself: false,
  },
});

function checkout(
  path: string,
  options: { readonly linked?: boolean; readonly originUrl?: string | null } = {},
) {
  return {
    path,
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    originUrl: options.originUrl === undefined ? "git@github.com:acme/shop.git" : options.originUrl,
    directoryName: "shop",
    worktree:
      options.linked === true
        ? { _tag: "Linked", mainPath: "/home/dev/Projects/shop" }
        : { _tag: "Main" },
    placement: { _tag: "Repositories" },
    status: { _tag: "Failed", message: "" },
    github: null,
    scannedAt: now,
  } satisfies Checkout;
}

const shopKey = RepositoryKey.make("remote:github.com/acme/shop");

function fleetWith(checkouts: Repository["checkouts"]) {
  return {
    hubVersion: "0.0.0",
    hubCommit: null,
    newerVersion: null,
    groups: [],
    machines: [online, offline, locked],
    repositories: [
      {
        key: shopKey,
        identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
        name: "shop",
        label: "shop",
        checkouts,
      },
    ],
    archive: [],
    polling: defaultPollingSettings,
    cleanup: defaultCleanupSettings,
    automation: defaultAutomationSettings,
    prices: [],
  } satisfies Fleet;
}

const onEveryMachine = fleetWith([
  { machineId: online.id, checkout: checkout("/home/dev/Projects/shop-feature", { linked: true }) },
  { machineId: online.id, checkout: checkout("/home/dev/Projects/shop") },
  { machineId: online.id, checkout: checkout("/home/dev/scratch/shop") },
  { machineId: offline.id, checkout: checkout("/home/dev/Projects/shop") },
  { machineId: locked.id, checkout: checkout("/home/dev/Projects/shop") },
]);

function outcomeName(outcome: ActionOutcome | null) {
  if (outcome === null) {
    return null;
  }

  return outcome._tag === "Skipped" ? outcome.reason._tag : outcome._tag;
}

function withoutRepositories(from: Machine): Machine {
  return { ...from, features: { ...from.features, repositories: false } };
}

describe("planBatch", () => {
  test(
    "checks support and permissions on every machine before sending reviewed build folders",
    testEffect(() =>
      Effect.gen(function* () {
        const cleanup: AgentCapabilities = {
          ...everything,
          allowedTiers: ["cleanup"],
          checksCleanup: true,
        };

        const current = machine("cccccccc-0000-4000-8000-000000000000", {
          capabilities: { ...cleanup, clearsRebuildable: true },
        });

        const machines = [current, offline, locked, machine(online.id, { capabilities: cleanup })];
        const path = "/home/dev/shop";

        const fleet = fleetWith(
          machines.map(({ id }) => ({ machineId: id, checkout: checkout(path) })),
        );

        const run = ({ id }: Machine) =>
          ({
            machineId: id,
            target: { repositoryKey: shopKey, folderId: "original", branch: "main", commit: "abc" },
            request: {
              _tag: "ClearRebuildable",
              path,
              folders: [{ path: "dist", stamp: "original" }],
            },
          }) as const;

        const plan = yield* planBatch(
          {
            _tag: "CleanUp",
            batchId: BatchId.make("aaaaaaaa-0000-4000-8000-000000000001"),
            runs: [run(current), run(offline), run(locked), run(online)],
          },
          { ...fleet, machines },
        );

        assert.deepEqual(
          plan.runs.map(({ outcome }) => outcomeName(outcome)),
          [null, "MachineOffline", "NotAllowed", "AgentOutdated"],
        );
      }),
    ),
  );

  test(
    "fetches each clone once, from its main worktree",
    testEffect(() =>
      Effect.gen(function* () {
        const plan: BatchPlan = yield* planBatch(
          { _tag: "Fetch", scope: { _tag: "All" } },
          onEveryMachine,
        );

        assert.deepEqual(
          plan.runs.map(({ machineId: target, request, outcome }) => ({
            machine: target,
            request,
            outcome: outcomeName(outcome),
          })),
          [
            {
              machine: online.id,
              request: { _tag: "Fetch", path: "/home/dev/Projects/shop" },
              outcome: null,
            },
            {
              machine: online.id,
              request: { _tag: "Fetch", path: "/home/dev/scratch/shop" },
              outcome: null,
            },
            {
              machine: offline.id,
              request: { _tag: "Fetch", path: "/home/dev/Projects/shop" },
              outcome: "MachineOffline",
            },
            {
              machine: locked.id,
              request: { _tag: "Fetch", path: "/home/dev/Projects/shop" },
              outcome: "NotAllowed",
            },
          ],
        );
      }),
    ),
  );

  test(
    "pulls every worktree separately, since each has its own branch",
    testEffect(() =>
      Effect.gen(function* () {
        const plan = yield* planBatch(
          {
            _tag: "Pull",
            targets: [
              {
                machineId: online.id,
                repositoryKey: shopKey,
                path: "/home/dev/Projects/shop-feature",
              },
              { machineId: online.id, repositoryKey: shopKey, path: "/home/dev/Projects/shop" },
              { machineId: online.id, repositoryKey: shopKey, path: "/home/dev/scratch/shop" },
            ],
            scope: { _tag: "Machine", machineId: online.id },
          },
          onEveryMachine,
        );

        assert.deepEqual(
          plan.runs.map(({ path }) => path),
          ["/home/dev/Projects/shop-feature", "/home/dev/Projects/shop", "/home/dev/scratch/shop"],
        );
        assert.deepEqual(plan.scope, { _tag: "Machine", machineName: "aaaa" });
      }),
    ),
  );

  test(
    "a repository pull excludes a second clone scanned after confirmation",
    testEffect(() =>
      Effect.gen(function* () {
        const plan: BatchPlan = yield* planBatch(
          {
            _tag: "Pull",
            targets: [{ machineId: online.id, repositoryKey: shopKey, path: "/work/shop" }],
            scope: { _tag: "Repository", repositoryKey: shopKey },
          },
          fleetWith([
            { machineId: online.id, checkout: checkout("/work/shop") },
            { machineId: online.id, checkout: checkout("/src/shop") },
          ]),
        );

        assert.deepEqual(
          plan.runs.map(({ request }) => request),
          [{ _tag: "Pull", path: "/work/shop", repositoryKey: shopKey }],
        );
      }),
    ),
  );

  test(
    "the first GitHub clone uses the selected machines and respects each machine's Git policy",
    testEffect(() =>
      Effect.gen(function* () {
        const plan = yield* planBatch(
          {
            _tag: "CloneGithub",
            path: "Acme/Books",
            targets: [
              { machineId: online.id, destination: "~/Code/Books" },
              { machineId: locked.id, destination: "/work/Books" },
            ],
          },
          { ...onEveryMachine, repositories: [] },
        );

        assert.equal(plan.kind, "Clone");
        assert.deepEqual(plan.scope, { _tag: "Repository", repositoryName: "Acme/Books" });
        assert.match(plan.runs[0], {
          machineId: online.id,
          repositoryKey: "remote:github.com/acme/books",
          path: "/home/dev/Code/Books",
          request: {
            _tag: "Clone",
            url: "https://github.com/Acme/Books.git",
            destination: "~/Code/Books",
          },
          outcome: null,
        });
        assert.equal(plan.runs[1]?.machineId, locked.id);
        assert.equal(plan.runs[1]?.outcome?._tag, "Skipped");
      }),
    ),
  );

  test(
    "clones from the most common origin into each chosen destination",
    testEffect(() =>
      Effect.gen(function* () {
        const plan = yield* planBatch(
          {
            _tag: "Clone",
            repositoryKey: shopKey,
            targets: [{ machineId: offline.id, destination: "~/Code/shop" }],
          },
          fleetWith([
            {
              machineId: online.id,
              checkout: checkout("/a", { originUrl: "https://github.com/acme/shop.git" }),
            },
            {
              machineId: online.id,
              checkout: checkout("/b", { originUrl: "git@github.com:acme/shop.git" }),
            },
            {
              machineId: locked.id,
              checkout: checkout("/c", { originUrl: "git@github.com:acme/shop.git" }),
            },
          ]),
        );

        assert.deepEqual(
          plan.runs.map(({ path, request }) => ({ path, request })),
          [
            {
              path: "/home/dev/Code/shop",
              request: {
                _tag: "Clone",
                url: "git@github.com:acme/shop.git",
                destination: "~/Code/shop",
              },
            },
          ],
        );
      }),
    ),
  );

  test(
    "clones nothing onto a machine whose repositories are off, even while it is offline",
    testEffect(() =>
      Effect.gen(function* () {
        const fleet = fleetWith([{ machineId: online.id, checkout: checkout("/a") }]);

        const plan = yield* planBatch(
          {
            _tag: "Clone",
            repositoryKey: shopKey,
            targets: [
              { machineId: locked.id, destination: "~/Code/shop" },
              { machineId: offline.id, destination: "~/Code/shop" },
            ],
          },
          {
            ...fleet,
            machines: [online, ...[locked, offline].map(withoutRepositories)],
          },
        );

        assert.deepEqual(
          plan.runs.map(({ outcome }) => outcomeName(outcome)),
          ["RepositoriesOff", "RepositoriesOff"],
        );
      }),
    ),
  );

  test(
    "acts on a group's repositories and names the group",
    testEffect(() =>
      Effect.gen(function* () {
        const docsKey = RepositoryKey.make("remote:github.com/acme/docs");

        const shopFleet = fleetWith([
          { machineId: online.id, checkout: checkout("/home/dev/Projects/shop") },
        ]);

        const fleet: Fleet = {
          ...shopFleet,
          repositories: [
            ...shopFleet.repositories,
            {
              key: docsKey,
              identity: { _tag: "Remote", host: "github.com", path: "acme/docs" },
              name: "docs",
              label: "docs",
              checkouts: [
                {
                  machineId: online.id,
                  checkout: {
                    ...checkout("/home/dev/Projects/docs"),
                    identity: { _tag: "Remote", host: "github.com", path: "acme/docs" },
                    originUrl: "git@github.com:acme/docs.git",
                  },
                },
              ],
            },
          ],
        };

        const pull = yield* planBatch(
          {
            _tag: "Pull",
            targets: [
              { machineId: online.id, repositoryKey: docsKey, path: "/home/dev/Projects/docs" },
            ],
            scope: {
              _tag: "Repositories",
              groupName: "Work",
              repositoryKeys: [docsKey, RepositoryKey.make("remote:github.com/acme/gone")],
            },
          },
          fleet,
        );

        assert.deepEqual(
          pull.runs.map(({ path }) => path),
          ["/home/dev/Projects/docs"],
        );
        assert.deepEqual(pull.scope, { _tag: "Group", groupName: "Work", repositories: 1 });

        const clone = yield* planBatch(
          {
            _tag: "CloneRepositories",
            groupName: "Work",
            clones: [
              { repositoryKey: shopKey, machineId: offline.id, destination: "~/Projects/shop" },
              { repositoryKey: docsKey, machineId: offline.id, destination: "~/Projects/docs" },
            ],
          },
          fleet,
        );

        assert.equal(clone.kind, "Clone");
        assert.deepEqual(clone.scope, { _tag: "Group", groupName: "Work", repositories: 2 });
        assert.deepEqual(
          clone.runs.map(({ path, request }) => ({ path, request })),
          [
            {
              path: "/home/dev/Projects/shop",
              request: {
                _tag: "Clone",
                url: "git@github.com:acme/shop.git",
                destination: "~/Projects/shop",
              },
            },
            {
              path: "/home/dev/Projects/docs",
              request: {
                _tag: "Clone",
                url: "git@github.com:acme/docs.git",
                destination: "~/Projects/docs",
              },
            },
          ],
        );
      }),
    ),
  );

  test(
    "refuses what it can't plan",
    testEffect(() =>
      Effect.gen(function* () {
        const noOrigin = fleetWith([
          { machineId: online.id, checkout: checkout("/a", { originUrl: null }) },
        ]);

        const failure = (fleet: Fleet, request: Parameters<typeof planBatch>[0]) =>
          planBatch(request, fleet).pipe(
            Effect.flip,
            Effect.map(({ _tag }) => _tag),
          );

        assert.equal(
          yield* failure(noOrigin, {
            _tag: "Clone",
            repositoryKey: shopKey,
            targets: [{ machineId: offline.id, destination: "~/Code/shop" }],
          }),
          "NoCloneSource",
        );
        assert.equal(
          yield* failure(noOrigin, {
            _tag: "Pull",
            targets: [{ machineId: online.id, repositoryKey: shopKey, path: "/gone" }],
            scope: { _tag: "Checkout", machineId: online.id, path: "/gone" },
          }),
          "NothingToRun",
        );
        assert.equal(
          yield* failure(noOrigin, {
            _tag: "Fetch",
            scope: {
              _tag: "Repository",
              repositoryKey: RepositoryKey.make("remote:github.com/acme/other"),
            },
          }),
          "RepositoryNotFound",
        );
      }),
    ),
  );

  test(
    "needs the cleanup tier for a switch that discards changes",
    testEffect(() =>
      Effect.gen(function* () {
        const switcher = machine("eeeeeeee-0000-4000-8000-000000000000", {
          capabilities: everything,
        });

        const fleet: Fleet = {
          ...fleetWith([{ machineId: switcher.id, checkout: checkout("/home/dev/Projects/shop") }]),
          machines: [switcher],
        };

        const outcomeOf = (discardChanges: boolean) =>
          planBatch(
            {
              _tag: "Targeted",
              runs: [
                {
                  machineId: switcher.id,
                  request: {
                    _tag: "Switch",
                    path: "/home/dev/Projects/shop",
                    branch: "main",
                    stashChanges: true,
                    discardChanges,
                  },
                },
              ],
            },
            fleet,
          ).pipe(Effect.map(({ runs }) => runs.map(({ outcome }) => outcomeName(outcome))));

        assert.deepEqual(yield* outcomeOf(false), [null]);
        assert.deepEqual(yield* outcomeOf(true), ["NotAllowed"]);
      }),
    ),
  );

  test(
    "acts on archived checkouts only for actions that may reach them",
    testEffect(() =>
      Effect.gen(function* () {
        const archivedShop = {
          ...checkout("/home/dev/Archive/shop"),
          placement: { _tag: "Archive" as const, originalPath: null, archivedAt: null },
        };

        const fleet: Fleet = {
          ...fleetWith([{ machineId: online.id, checkout: checkout("/home/dev/Projects/shop") }]),
          machines: [
            machine(online.id, {
              capabilities: { ...everything, allowedTiers: ["git", "cleanup"] },
            }),
          ],
          archive: [
            {
              key: shopKey,
              identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
              name: "shop",
              label: "shop",
              checkouts: [{ machineId: online.id, checkout: archivedShop }],
            },
          ],
        };

        const plan = (request: TargetedRun["request"]) =>
          planBatch({ _tag: "Targeted", runs: [{ machineId: online.id, request }] }, fleet).pipe(
            Effect.map(({ runs }) => runs.map(({ path, outcome }) => [path, outcomeName(outcome)])),
          );

        assert.deepEqual(yield* plan({ _tag: "Unarchive", path: "/home/dev/Archive/shop" }), [
          ["/home/dev/Archive/shop", null],
        ]);
        assert.deepEqual(yield* plan({ _tag: "Unarchive", path: "/home/dev/Projects/shop" }), [
          ["/home/dev/Projects/shop", "Failed"],
        ]);
        assert.deepEqual(yield* plan({ _tag: "Stash", path: "/home/dev/Archive/shop" }), [
          ["/home/dev/Archive/shop", "Failed"],
        ]);
        assert.deepEqual(
          yield* plan({
            _tag: "RemoveWorktree",
            path: "/home/dev/Archive/shop",
            worktree: "/w",
            deleteBranch: null,
            fingerprint: "f",
            discardChanges: false,
          }),
          [["/w", null]],
        );
      }),
    ),
  );

  test(
    "empties what's still in the trash when some of it has already gone",
    testEffect(() =>
      Effect.gen(function* () {
        const kept = TrashId.make("11111111-1111-4111-8111-111111111111");
        const gone = TrashId.make("22222222-2222-4222-8222-222222222222");

        const withTrash: Machine = {
          ...online,
          trash: [
            {
              id: kept,
              originalPath: "/home/dev/Projects/old",
              identity: { _tag: "RootCommit", sha: "abc" },
              directoryName: "old",
              branch: "main",
              lastCommit: null,
              trashedAt: now,
              firstSeenAt: now,
              sizeBytes: 0,
              worktrees: [],
            },
          ],
        };

        const fleet: Fleet = { ...fleetWith([]), machines: [withTrash] };

        const purge = (id: TrashId) => ({
          machineId: online.id,
          request: { _tag: "Purge" as const, target: { _tag: "Checkout" as const, id } },
        });

        const plan = yield* planBatch(
          { _tag: "Targeted", runs: [purge(gone), purge(kept)] },
          fleet,
        );

        assert.deepEqual(
          plan.runs.map(({ path, repositoryName, outcome }) => [
            path,
            repositoryName,
            outcomeName(outcome),
          ]),
          [
            [gone, "Missing trash item", "NotInTrash"],
            ["/home/dev/Projects/old", "old", "NotAllowed"],
          ],
        );
      }),
    ),
  );

  test(
    "trash can be deleted while the hub has repositories off, but not while the machine does",
    testEffect(() =>
      Effect.gen(function* () {
        const id = TrashId.make("11111111-1111-4111-8111-111111111111");

        const cleaner = machine("eeeeeeee-0000-4000-8000-000000000000", {
          capabilities: { ...everything, allowedTiers: ["git", "cleanup"] },
        });

        const fleet: Fleet = {
          ...fleetWith([]),
          machines: [
            {
              ...withoutRepositories(cleaner),
              trash: [
                {
                  id,
                  originalPath: "/home/dev/Projects/old",
                  identity: { _tag: "RootCommit", sha: "abc" },
                  directoryName: "old",
                  branch: "main",
                  lastCommit: null,
                  trashedAt: now,
                  firstSeenAt: now,
                  sizeBytes: 0,
                  worktrees: [],
                },
              ],
            },
          ],
        };

        const turnedOffOnMachine: Fleet = {
          ...fleet,
          machines: fleet.machines.map((shown) => ({
            ...shown,
            allowsRepositories: false,
            trash: [],
          })),
        };

        const outcomeOf = (request: TargetedRun["request"], shown = fleet) =>
          planBatch({ _tag: "Targeted", runs: [{ machineId: cleaner.id, request }] }, shown).pipe(
            Effect.map(({ runs }) => runs.map(({ outcome }) => outcomeName(outcome))),
          );

        assert.deepEqual(yield* outcomeOf({ _tag: "Restore", target: { _tag: "Checkout", id } }), [
          "RepositoriesOff",
        ]);
        assert.deepEqual(yield* outcomeOf({ _tag: "Purge", target: { _tag: "Checkout", id } }), [
          null,
        ]);
        assert.deepEqual(
          yield* outcomeOf({ _tag: "Purge", target: { _tag: "Checkout", id } }, turnedOffOnMachine),
          ["RepositoriesOff"],
        );
      }),
    ),
  );
});

test(
  "fetch skips unavailable copies and a direct discard cannot run on them",
  testEffect(() =>
    Effect.gen(function* () {
      const path = "/work/shop";

      const fleet = fleetWith([
        { machineId: online.id, checkout: { ...checkout(path), unavailable: true } },
        { machineId: online.id, checkout: checkout("/work/other") },
      ]);

      const fetch = yield* planBatch(
        { _tag: "Fetch", scope: { _tag: "Repository", repositoryKey: shopKey } },
        fleet,
      );

      assert.deepEqual(
        fetch.runs.map((run) => [run.path, outcomeName(run.outcome)]),
        [
          [path, "CheckoutUnavailable"],
          ["/work/other", null],
        ],
      );

      const discard = yield* planBatch(
        { _tag: "Targeted", runs: [{ machineId: online.id, request: { _tag: "Discard", path } }] },
        fleet,
      );

      assert.match(discard.runs, [{ outcome: { _tag: "Failed" } }]);
    }),
  ),
);

test(
  "fetch keeps a linked checkout separate from a replacement repo at its old main path",
  testEffect(() =>
    Effect.gen(function* () {
      const path = "/work/linked";

      const original = fleetWith([
        { machineId: online.id, checkout: checkout(path, { linked: true }) },
      ]);

      const identity = { _tag: "Remote", host: "github.com", path: "acme/other" } as const;

      const replacement = {
        identity,
        key: RepositoryKey.make("remote:github.com/acme/other"),
        name: "other",
        label: "other",
        checkouts: [
          { machineId: online.id, checkout: { ...checkout("/home/dev/Projects/shop"), identity } },
        ],
      };

      const fleet = { ...original, repositories: [...original.repositories, replacement] };

      const single = yield* planBatch(
        { _tag: "Fetch", scope: { _tag: "Checkout", machineId: online.id, path } },
        fleet,
      );

      assert.deepEqual(
        single.runs.map((run) => run.path),
        [path],
      );
      const all = yield* planBatch({ _tag: "Fetch", scope: { _tag: "All" } }, fleet);
      assert.deepEqual(
        all.runs.map((run) => run.repositoryKey),
        [shopKey, replacement.key],
      );
    }),
  ),
);
