import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Order } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../../activity/activityStore.ts";
import { CheckoutStore } from "../../catalogue/checkoutStore.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machine = MachineId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";
const path = "/src/app";
const identity = { _tag: "Remote", host: "example.test", path: "app" };
const empty = { items: [], total: 0 };

const linked = { originalPath: "/work", trashedPath: "/trash/work" };

const cases = [
  [{ _tag: "Pull", path }, { repositoryKey: "remote:example.test/app" }, { _tag: "UpToDate" }, {}],
  [
    {
      _tag: "Switch",
      path: "/src/escaped\u0000",
      branch: "release",
      stashChanges: false,
      discardChanges: true,
    },
    {},
    { _tag: "Switched", branch: "release", stashedFiles: 0, savedCommits: 0, discardedFiles: 3 },
    {},
  ],
  [
    { _tag: "Switch", path, branch: "main" },
    { stashChanges: false, discardChanges: false },
    { _tag: "Switched", branch: "main", savedCommits: 2 },
    { stashedFiles: 0, discardedFiles: 0 },
  ],
  [
    { _tag: "RemoveWorktree", path, worktree: "/branch", fingerprint: "abc" },
    { discardChanges: false, deleteBranch: null },
    { _tag: "WorktreeRemoved" },
    {
      stashedFiles: 0,
      discardedFiles: 0,
      savedCommits: 0,
      deletedIgnored: 0,
      branchDeleted: false,
    },
  ],
  [
    { _tag: "RemoveWorktree", path, worktree: "/branch-2", fingerprint: "abc" },
    { discardChanges: false, deleteBranch: null },
    { _tag: "WorktreeRemoved" },
    {
      stashedFiles: 0,
      discardedFiles: 0,
      savedCommits: 0,
      deletedIgnored: 0,
      branchDeleted: false,
    },
  ],
  [
    { _tag: "Delete", path, fingerprint: "def" },
    { discardUniqueWork: false },
    { _tag: "Deleted" },
    {},
  ],
  [{ _tag: "Archive", path }, {}, { _tag: "Archived", path }, { worktrees: [] }],
  [{ _tag: "Unarchive", path }, {}, { _tag: "Unarchived", path }, { worktrees: [] }],
  [
    { _tag: "DeleteBranches", path, branches: [{ name: "feature", sha: "abc" }] },
    {},
    { _tag: "BranchesDeleted", branches: 1 },
    { skipped: [] },
  ],
  [
    { _tag: "DropStashes", path, stashes: [{ index: 0, sha: "abc" }] },
    {},
    { _tag: "StashesDropped", stashes: 1 },
    { missing: 0 },
  ],
  [
    { _tag: "Restore", target: { _tag: "Checkout", id: randomUUID() } },
    {},
    { _tag: "Restored" },
    { branch: null, path: null },
  ],
] as const;

const upgrade = upgradedTestDatabase(
  "0011_wireFields",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const info = {
      hostname: "studio",
      prettyName: null,
      platform: "darwin",
      homeDirectory: "/studio",
      agentVersion: "1.0.0",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: {
        os: "macOS",
        architecture: "arm64",
        cpu: { model: "M1", cores: 8 },
        memoryBytes: 123,
        bootedAt: at,
        versions: { node: null, git: null },
      },
    };

    const usage = {
      disk: { totalBytes: 100, freeBytes: 50 },
      loadAverage: [1, 2, 3],
      sampledAt: at,
    };

    const trash = [
      {
        id: randomUUID(),
        originalPath: path,
        directoryName: "app",
        identity,
        branch: null,
        lastCommit: null,
        trashedAt: at,
        sizeBytes: 12,
      },
    ];

    const complete = { ...trash[0], id: randomUUID(), worktrees: [linked] };
    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at,usage_json,trash_json)
 values (${machine},'hash',${JSON.stringify(info)},'[]',${at},${JSON.stringify(usage)},${JSON.stringify([...trash, complete])})`;

    const git = {
      head: { _tag: "Detached" },
      lastCommit: null,
      changed: empty,
      untracked: empty,
      lastFetchedAt: null,
      stashes: { items: [{ index: 0, message: "save\0work" }], total: 1 },
      branches: { items: [{ name: "main", upstream: null }], total: 1 },
    };

    const checkout = {
      path,
      identity,
      directoryName: "app",
      worktree: { _tag: "Main" },
      status: { _tag: "Read", git },
      scannedAt: at,
      github: {
        defaultBranch: "main",
        remoteSha: "abc",
        trackingSha: null,
        pullRequests: [],
        checkedAt: at,
      },
    };

    yield* sql`insert into checkouts(machine_id,path,checkout_json) values (${machine},${path},${JSON.stringify(checkout)})`;

    const previous = { ...checkout, path: "/src/previous", placement: { _tag: "Projects" } };
    yield* sql`insert into checkouts(machine_id,path,checkout_json) values (${machine},${previous.path},${JSON.stringify(previous, null, 2)})`;

    for (const [index, [request, , result]] of cases.entries()) {
      const id = randomUUID();
      yield* sql`insert into action_batches(id,kind,scope_json,requested_at) values (${id},${request._tag},'{"_tag":"All"}',${at})`;
      yield* sql`insert into action_runs(id,batch_id,machine_id,machine_name,repository_key,repository_name,path,request_json,status,outcome_json,finished_at)
  values (${id},${id},${machine},'studio','remote:example.test/app','app',${request._tag === "RemoveWorktree" ? path : String(index)},${JSON.stringify(request)},'Succeeded',${JSON.stringify({ _tag: "Succeeded", result })},${at})`;
    }
  }),
);

test(
  "upgrades stored readings and activity without granting discard permission or losing recorded values",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      assert.match(yield* machines.find(machine), {
        info: { agentRuntime: "node", system: { model: null, kind: null, hypervisor: null } },
        usage: { disks: [{ purgeableBytes: 0 }], memoryUsedBytes: null },
        trash: [{ worktrees: [], originalPath: path }, { worktrees: [linked] }],
      });
      const checkouts = yield* CheckoutStore;
      assert.match(
        [...(yield* checkouts.onMachine(machine)).values()].toSorted((left, right) =>
          Order.String(left.path, right.path),
        ),
        [
          {
            originUrl: null,
            placement: { _tag: "Repositories" },
            github: { mergedPullRequests: [] },
            status: {
              git: {
                operation: null,
                defaultBranch: null,
                deletedBranches: empty,
                droppedStashes: empty,
                worktrees: [],
                branches: { items: [{ tip: null }] },
                stashes: { items: [{ sha: null, message: "save\0work" }] },
              },
            },
          },
          { path: "/src/previous", placement: { _tag: "Repositories" } },
        ],
      );
      const activity = yield* ActivityStore;
      const runs = yield* activity.latestRuns({ role: "admin" });

      for (const [index, [request, flags, result, fields]] of cases.entries()) {
        const target = request._tag === "RemoveWorktree" ? request.worktree : String(index);
        const run = runs.find((item) => item.path === target);
        assert(run?.state._tag === "Finished");
        assert.deepEqual<unknown>(run.request, { ...request, ...flags });
        assert.deepEqual<unknown>(run.state.outcome, {
          _tag: "Succeeded",
          result: { ...result, ...fields },
        });
      }

      assert.deepEqual(
        yield* activity.triedToPurge(
          [TrashId.make("00000000-0000-4000-8000-000000000001")],
          DateTime.makeUnsafe("9999-01-01"),
        ),
        new Set(),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(MachineStore.layer, CheckoutStore.layer, ActivityStore.layer).pipe(
          Layer.provide(upgrade),
        ),
      ),
    ),
  ),
);
