import { DateTime, Effect, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { batchOf, cleanupClient, done, inspected, none } from "./testCleanupClient.ts";
import { checkoutPath, orchard } from "./testFleetClient.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { InspectionResult, WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

const worktreePath = "/elsewhere/pruning";

const finished: WorktreeInspection = {
  sha: "d4",
  fingerprint: "machine-secret",
  path: worktreePath,
  missing: null,
  branch: "pruning",
  locked: null,
  changedFiles: 0,
  untrackedFiles: 0,
  unreachableCommits: 0,
  nestedRepository: null,
  ignored: none,
  caches: [{ path: "node_modules", sizeBytes: 4000 }],
};

const ofWorktree = (changes: Partial<WorktreeInspection> = {}): InspectionResult => ({
  _tag: "WorktreeInspected",
  inspection: { ...finished, ...changes },
});

const read = (copy: Checkout, git: GitStatus): Checkout => ({
  ...copy,
  status: { _tag: "Read", git },
});

const localBranch = (
  name: string,
  tip: { readonly sha: string; readonly merged: boolean; readonly localCommits: number },
) => ({
  name,
  upstream: null,
  tip: {
    ...tip,
    subject: "Prune the pear",
    committedAt: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
    pushed: tip.merged,
  },
});

const grafting = localBranch("grafting", { sha: "a1", merged: false, localCommits: 3 });
const mulching = localBranch("mulching", { sha: "e5", merged: true, localCommits: 0 });
const main = localBranch("main", { sha: "f6", merged: true, localCommits: 0 });
const develop = localBranch("develop", { sha: "07", merged: true, localCommits: 0 });
const pruning = localBranch("pruning", { sha: "d4", merged: true, localCommits: 0 });

const withBranches = (git: GitStatus, ...items: GitStatus["branches"]["items"]): GitStatus => ({
  ...git,
  branches: { items, total: items.length },
});

test(
  "delete-branches says which work is only here and which branches are kept, and why",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, git, copy, report, list, act, finish } = yield* cleanupClient;
      yield* report(read(copy, withBranches(git, grafting, mulching, main, develop, pruning)));
      const page = yield* list("delete-branches", orchard);
      assert.match(page.current, [
        { name: "grafting", sha: "a1", standing: "LocalOnly", commitsOnlyHere: 3, blocked: null },
        { name: "mulching", sha: "e5", standing: "Merged", commitsOnlyHere: 0, blocked: null },
        { name: "pruning", blocked: /Checked out in the worktree at \/elsewhere\/pruning/ },
        { name: "main", blocked: "The Cleanup settings ignore this branch." },
        { name: "develop", blocked: "The Cleanup settings ignore this branch." },
      ]);
      assert(page.revision);
      const at = { machineId: machineId, path: checkoutPath };

      const started = yield* act(
        "DeleteBranches",
        {
          target: orchard,
          branches: [
            { ...at, name: "grafting", sha: "a1" },
            { ...at, name: "mulching", sha: "e5" },
          ],
        },
        page.revision,
      );

      assert.contains(started.help ?? "", "list the restore area");
      assert.deepEqual(yield* finish(done), {
        _tag: "DeleteBranches",
        path: checkoutPath,
        branches: [
          { name: "grafting", sha: "a1" },
          { name: "mulching", sha: "e5" },
        ],
      });
    }),
  ),
);

test(
  "a copy whose chosen branch changed is skipped and other branches don't matter",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { machineId, git, copy, sibling, report, act, review, finish } = client;
      yield* report(
        read(copy, withBranches(git, grafting)),
        read(sibling, withBranches(git, mulching)),
      );
      const revision = yield* review("delete-branches", orchard);
      const regrafted = localBranch("grafting", { sha: "b9", merged: false, localCommits: 4 });
      yield* report(
        read(copy, withBranches(git, regrafted)),
        read(sibling, withBranches(git, mulching, grafting)),
      );

      const started = yield* act(
        "DeleteBranches",
        {
          target: orchard,
          branches: [
            { machineId, path: checkoutPath, name: "grafting", sha: "a1" },
            { machineId, path: sibling.path, name: "mulching", sha: "e5" },
          ],
        },
        revision,
      );

      assert.match(yield* finish(done), { _tag: "DeleteBranches", path: sibling.path });
      assert.match((yield* batchOf(client, started)).current, {
        batch: { counts: { Succeeded: 1, Skipped: 1 } },
      });
    }),
  ),
);

test(
  "a branch that now holds work only here needs another look, and a kept one can't be chosen",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, git, copy, report, act, review } = yield* cleanupClient;
      yield* report(read(copy, withBranches(git, mulching, main)));
      const revision = yield* review("delete-branches", machineId);
      const at = { machineId, path: checkoutPath };

      const deleting = (name: string, sha: string) =>
        Effect.flip(
          act("DeleteBranches", { target: machineId, branches: [{ ...at, name, sha }] }, revision),
        );

      assert.equal((yield* deleting("main", "f6"))._tag, "InvalidAction");
      const unmerged = localBranch("mulching", { sha: "e5", merged: false, localCommits: 2 });
      yield* report(read(copy, withBranches(git, unmerged, main)));
      assert.equal((yield* deleting("mulching", "e5"))._tag, "ActionChanged");
    }),
  ),
);

test(
  "a copy that becomes unavailable after the review doesn't stop the rest",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { hub, machineId, copy, sibling, report, act, review, finish } = client;
      const paths = [checkoutPath, sibling.path];

      const requests = [
        [
          "delete-branches",
          "DeleteBranches",
          { branches: paths.map((path) => ({ machineId, path, name: "grafting", sha: "a1" })) },
        ],
        [
          "drop-stashes",
          "DropStashes",
          { stashes: paths.map((path) => ({ machineId, path, sha: "b2" })) },
        ],
      ] as const;

      for (const [area, action, chosen] of requests) {
        yield* report(copy, sibling);
        const revision = yield* review(area, orchard);
        yield* hub.checkouts.apply({
          machineId,
          changed: [],
          removedPaths: [],
          unavailablePaths: [checkoutPath],
        });
        yield* hub.feed.invalidate;
        const started = yield* act(action, { target: orchard, ...chosen }, revision);
        assert.match(yield* finish(done), { _tag: action, path: sibling.path });
        assert.match((yield* batchOf(client, started)).current, {
          batch: { counts: { Succeeded: 1, Failed: 1 } },
        });
      }
    }),
  ),
);

test(
  "a repo with active and archived copies is listed once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, sibling, report, list } = yield* cleanupClient;
      yield* report({
        ...sibling,
        placement: { _tag: "Archive", originalPath: sibling.path, archivedAt: hub.now },
      });

      for (const area of ["delete-branches", "drop-stashes"] as const) {
        assert.match((yield* list(area)).current, [{ key: orchard }]);
      }
    }),
  ),
);

test(
  "drop-stashes names each stash and drops the chosen one by its commit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, git, copy, report, list, act, finish } = yield* cleanupClient;
      const page = yield* list("drop-stashes", orchard);
      assert.match(page.current, [
        { path: checkoutPath, index: 0, sha: "b2", message: "Half a trellis", blocked: null },
      ]);
      assert.notContains(page.help ?? "", "left out");
      assert(page.revision);

      const newer = { index: 0, sha: "c4", message: "A new gate" };
      const older = { index: 1, sha: "b2", message: "Half a trellis" };
      yield* report(read(copy, { ...git, stashes: { items: [newer, older], total: 5 } }));
      assert.contains((yield* list("drop-stashes", orchard)).help ?? "", "left out: 3");

      yield* act(
        "DropStashes",
        { target: orchard, stashes: [{ machineId, path: checkoutPath, sha: "b2" }] },
        page.revision,
      );

      assert.deepEqual(yield* finish(done), {
        _tag: "DropStashes",
        path: checkoutPath,
        stashes: [{ index: 0, sha: "b2" }],
      });
    }),
  ),
);

test(
  "remove-worktree names its caches, keeps its branch and sends the inspected fingerprint",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { list, act, inspect, finish } = client;
      const inspectionId = yield* inspect(ofWorktree(), worktreePath);
      const page = yield* list("remove-worktree", inspectionId);
      assert.match(page.current, {
        path: worktreePath,
        repositoryPath: checkoutPath,
        branch: "pruning",
        blocked: null,
        caches: [{ path: "node_modules", sizeBytes: 4000 }],
      });
      assert(!JSON.stringify(page).includes("machine-secret"));
      assert(page.revision);
      const started = yield* act("RemoveWorktree", { inspectionId }, page.revision);
      assert.contains(started.help ?? "", "--detach");
      assert.deepEqual(
        yield* finish({ _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } }),
        {
          _tag: "RemoveWorktree",
          path: checkoutPath,
          worktree: worktreePath,
          fingerprint: "machine-secret",
          discardChanges: false,
          deleteBranch: null,
        },
      );
      assert.contains((yield* batchOf(client, started)).help ?? "", "Inspect it again");
    }),
  ),
);

test(
  "a report waiting for the batch to commit stops worktree removal from a replacement repo",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* cleanupClient;
      const { act, copy, inspect, report, reportDuringDispatch, review } = client;
      const inspectionId = yield* inspect(ofWorktree(), worktreePath);
      const revision = yield* review("remove-worktree", inspectionId);

      const result = yield* reportDuringDispatch(
        report({
          ...copy,
          identity: { _tag: "Remote", host: "example.test", path: "replacement" },
          originUrl: "https://example.test/replacement",
        }),
        act("RemoveWorktree", { inspectionId }, revision),
      );

      assert.match((yield* batchOf(client, result)).current, {
        runs: [
          { state: { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } } },
        ],
      });
    }),
  ),
);

test(
  "remove-worktree refuses a nested repo, and work an older agent can't name",
  liveEffect(() =>
    Effect.gen(function* () {
      const { list, act, inspect } = yield* cleanupClient;

      const refusals: ReadonlyArray<readonly [Partial<WorktreeInspection>, string]> = [
        [{ nestedRepository: "vendor/pump" }, "another repo at vendor/pump"],
        [{ untrackedFiles: 1 }, "Update FleetFrog on it first"],
      ];

      for (const [changes, reason] of refusals) {
        const inspectionId = yield* inspect(ofWorktree(changes), worktreePath);
        const { revision } = yield* list("remove-worktree", inspectionId);
        assert(revision);
        const failure = yield* Effect.flip(act("RemoveWorktree", { inspectionId }, revision));
        assert(failure._tag === "InvalidAction" && failure.unavailable);
        assert.contains(failure.reason, reason);
      }
    }),
  ),
);

test(
  "remove-worktree needs an agent as new as the hub, which checks for a paused Git operation",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, list, inspect, setAgentVersion } = yield* cleanupClient;
      const inspectionId = yield* inspect(ofWorktree(), worktreePath);
      yield* setAgentVersion("1.0.0");
      assert.match((yield* list("remove-worktree", inspectionId)).current, {
        blocked: /Update FleetFrog on it first/,
      });

      yield* SubscriptionRef.set(hub.updates.release, new Set());
      yield* hub.feed.invalidate;
      assert.match((yield* list("remove-worktree", inspectionId)).current, {
        blocked: /Update FleetFrog on it first/,
      });
    }),
  ),
);

test(
  "each inspection only allows the action for what it checked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { list, inspect } = yield* cleanupClient;
      const ofMain = yield* inspect(inspected);
      const ofLinked = yield* inspect(ofWorktree(), worktreePath);

      for (const [area, inspectionId] of [
        ["remove-worktree", ofMain],
        ["trash", ofLinked],
      ] as const) {
        assert.match(yield* Effect.flip(list(area, inspectionId)), { _tag: "InvalidAction" });
      }
    }),
  ),
);
