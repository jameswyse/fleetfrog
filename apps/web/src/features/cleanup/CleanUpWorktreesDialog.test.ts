import { DateTime, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { RunId, type BatchDetail } from "@fleetfrog/protocol/domain/activity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { StartBatch } from "../actions/StartBatch.ts";
import { machine, repository } from "../actions/testActionTargets.ts";
import { CleanUpWorktreesDialog } from "./CleanUpWorktreesDialog.ts";
import { InspectWorktrees } from "./InspectWorktrees.ts";
import { button, batchId, connectedHub, pressEscape } from "./testCleanupDialog.ts";
import { inspected, removal, worktree } from "./testInspections.ts";

import type { ActionOutcome } from "@fleetfrog/protocol/domain/action";

const props = { machine, worktrees: [worktree], finished: [worktree] };
const result = { _tag: "WorktreeInspected", inspection: inspected } as const;
const remove = button("Remove 1 worktree and branches");
const at = DateTime.makeUnsafe("2026-10-20T00:00:00Z");

const combined = {
  ...removal,
  request: { ...removal.request, deleteBranch: { name: worktree.branch, sha: worktree.sha } },
};

const removed = {
  _tag: "WorktreeRemoved",
  stashedFiles: 0,
  discardedFiles: 0,
  savedCommits: 0,
  deletedIgnored: 0,
  branchDeleted: true,
} as const;

function batchWith(outcome: ActionOutcome): BatchDetail {
  return {
    batch: {
      id: batchId,
      kind: "RemoveWorktree",
      scope: { _tag: "Machine", machineName: "studio" },
      requestedAt: at,
      finishedAt: at,
      counts: {
        Queued: 0,
        Running: 0,
        Succeeded: 0,
        Failed: 0,
        Skipped: 0,
        Cancelled: 0,
        Interrupted: 0,
        MachineOffline: 0,
        [outcome._tag]: 1,
      },
      machineNames: ["studio"],
      requestedBy: null,
    },
    runs: [
      {
        output: [],
        run: {
          ...combined,
          id: RunId.make("aaaaaaaa-0000-4000-8000-000000000079"),
          batchId,
          machineName: "studio",
          repositoryKey: repository.key,
          repositoryName: "shop",
          path: worktree.mainPath,
          state: {
            _tag: "Finished",
            startedAt: at,
            finishedAt: at,
            outcome,
          },
        },
      },
    ],
  };
}

const detail = batchWith({ _tag: "Succeeded", result: removed });

const watchingRemoval = Effect.gen(function* () {
  const { layer, next, write } = yield* connectedHub;
  const play = yield* HtmlPlay.make(CleanUpWorktreesDialog, props).pipe(Effect.provide(layer));
  const check = yield* next;
  assert.deepEqual(check.payload, {
    machineId: machine.id,
    path: worktree.mainPath,
    worktree: worktree.path,
  });
  yield* write({ _tag: "Exit", clientId: 0, requestId: check.id, exit: Exit.succeed(result) });
  yield* TestHost.settle;
  yield* play.click(remove);
  const start = yield* next;
  assert.deepEqual(start.payload, { request: { _tag: "Targeted", runs: [combined] } });
  yield* write({
    _tag: "Exit",
    clientId: 0,
    requestId: start.id,
    exit: Exit.succeed({ batchId }),
  });
  yield* TestHost.settle;
  const watch = yield* next;
  assert.equal(watch.tag, "WatchBatch");

  return { play, next, write, watch };
});

test(
  "a refused watch lets the user check the batch in the audit log and close with Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, write, watch } = yield* watchingRemoval;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: watch.id,
        exit: Exit.fail(new Forbidden()),
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Only admins can do that.")).toExist();
      assert.equal(
        play.root.get(Locator.text("View in the audit log")).attrs?.href,
        `/settings/audit-log?batch=${batchId}`,
      );
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
test(
  "one batch removes worktrees and moves their branches even across a fleet update",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, write, watch, next } = yield* watchingRemoval;
      play.root.setProps({ ...props, finished: [] });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Removing 1 worktree…")).toExist();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: watch.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("Retrying…")).toExist();
      yield* TestClock.adjust("2 seconds");
      const retry = yield* next;
      assert.deepEqual(retry.payload, { batchId });
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: retry.id,
        values: [batchWith({ _tag: "Interrupted" })],
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Some results are unknown")).toExist();
      yield* write({ _tag: "Chunk", clientId: 0, requestId: retry.id, values: [detail] });
      yield* TestHost.settle;
      yield* play
        .expect(Locator.text("Removed 1 worktree and moved 1 branch to the Trash."))
        .toExist();
      yield* play.click(button("Done"));
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("stale or failed inspections leave no worktree to remove", () => {
  for (const options of [
    { finished: [], inspection: result },
    { finished: [worktree], inspection: { _tag: "Failed", message: "Offline" } as const },
  ]) {
    const scene = HtmlScene.start(CleanUpWorktreesDialog, { ...props, finished: options.finished });
    scene.resolve(InspectWorktrees, new Map([[worktree.path, options.inspection]]));
    assert(scene.query(Locator.text("Kept.")));
    assert.equal(scene.get(button("Remove 0 worktrees and branches")).attrs?.disabled, "");
    scene.click(button("Cancel")).emitted({ _tag: "Closed" });
  }
});

test("a refused retry still warns that the first removal may have happened", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props)
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .fail(StartBatch, new HubRequestUnconfirmed());

  assert(scene.query(Locator.text("may have applied")));
  scene.click(remove).fail(StartBatch, new HubRequestFailed({ message: "Offline" }));
  assert(scene.query(Locator.text("Offline")));
  assert(scene.query(Locator.text("Some results are unknown")));
});

test(
  "Escape closes a running clean-up while the hub is silent",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* watchingRemoval;
      assert.equal(
        play.root.get(Locator.text("View in the audit log")).attrs?.href,
        `/settings/audit-log?batch=${batchId}`,
      );
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a failed removal reports no worktree or branch removed", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props);
  scene
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .loaded("detail", {
      _tag: "Ready",
      value: batchWith({ _tag: "Failed", message: "Worktree changed" }),
    });
  assert(scene.query(Locator.text("Removed 0 worktrees and moved 0 branches")));
  assert(scene.query(Locator.text("Some worktrees were not removed")));
  scene.click(button("Done")).emitted({ _tag: "Closed" });
});

test("a kept branch is counted separately from its removed worktree", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props)
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .loaded("detail", {
      _tag: "Ready",
      value: batchWith({ _tag: "Succeeded", result: { ...removed, branchDeleted: false } }),
    });

  assert(scene.query(Locator.text("Removed 1 worktree and moved 0 branches")));
  assert(scene.query(Locator.text("Some branches stayed")));
});
