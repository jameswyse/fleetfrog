import { DateTime, Effect, Exit } from "effect";
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { BatchId, RunId, type BatchDetail } from "@fleetfrog/protocol/domain/activity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { machine, repository } from "../actions/testActionTargets.ts";
import { CleanUpWorktreesDialog } from "./CleanUpWorktreesDialog.ts";
import { InspectWorktrees } from "./InspectWorktrees.ts";
import { button, batchId, connectedHub, pressEscape } from "./testCleanupDialog.ts";
import { inspected, removal, worktree } from "./testInspections.ts";
import { WaitForBatch } from "./WaitForBatch.ts";

const props = { machine, worktrees: [worktree], finished: [worktree] };
const result = { _tag: "WorktreeInspected", inspection: inspected } as const;
const remove = button("Remove 1 worktree and branches");
const at = DateTime.makeUnsafe("2026-10-20T00:00:00Z");
const second = BatchId.make("aaaaaaaa-0000-4000-8000-000000000078");

const deletion = {
  machineId: machine.id,
  request: {
    _tag: "DeleteBranches",
    path: worktree.mainPath,
    branches: [{ name: "feature", sha: "feature-sha" }],
  },
} as const;

const detail: BatchDetail = {
  batch: {
    id: batchId,
    kind: "RemoveWorktree",
    scope: { _tag: "Machine", machineName: "studio" },
    requestedAt: at,
    finishedAt: at,
    counts: {
      Queued: 0,
      Running: 0,
      Succeeded: 1,
      Failed: 0,
      Skipped: 0,
      Cancelled: 0,
      Interrupted: 0,
      MachineOffline: 0,
    },
    machineNames: ["studio"],
    requestedBy: null,
  },
  runs: [
    {
      output: [],
      run: {
        ...removal,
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
          outcome: {
            _tag: "Succeeded",
            result: {
              _tag: "WorktreeRemoved",
              stashedFiles: 0,
              discardedFiles: 0,
              savedCommits: 0,
              deletedIgnored: 0,
            },
          },
        },
      },
    },
  ],
};

function finishedDeletion(outcome: "Interrupted" | "Succeeded"): BatchDetail {
  return {
    batch: {
      ...detail.batch,
      id: second,
      kind: "DeleteBranches",
      counts: {
        ...detail.batch.counts,
        Succeeded: outcome === "Succeeded" ? 1 : 0,
        Interrupted: outcome === "Interrupted" ? 1 : 0,
      },
    },
    runs: detail.runs.map(({ run }): BatchDetail["runs"][number] => ({
      output: [],
      run: {
        ...run,
        ...deletion,
        batchId: second,
        state: {
          _tag: "Finished",
          startedAt: at,
          finishedAt: at,
          outcome:
            outcome === "Interrupted"
              ? { _tag: "Interrupted" }
              : {
                  _tag: "Succeeded",
                  result: { _tag: "BranchesDeleted", branches: 1, skipped: [] },
                },
        },
      },
    })),
  };
}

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
  assert.deepEqual(start.payload, { request: { _tag: "Targeted", runs: [removal] } });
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
  "a refused watch lets the user check the batch in Activity and close with Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, write, watch } = yield* watchingRemoval;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: watch.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("couldn't access its data")).toExist();
      assert.equal(
        play.root.get(Locator.text("View in Activity")).attrs?.href,
        `/activity?batch=${batchId}`,
      );
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
test(
  "the submitted count survives a fleet update and only finished removals trigger deletion",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, write, watch, next } = yield* watchingRemoval;
      play.root.setProps({ ...props, finished: [] });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Removing 1 worktree…")).toExist();
      yield* pressEscape;
      assert.deepEqual(play.root.emitted, []);
      yield* write({ _tag: "Chunk", clientId: 0, requestId: watch.id, values: [detail] });
      yield* TestHost.settle;
      const branches = yield* next;
      assert.deepEqual(branches.payload, { request: { _tag: "Targeted", runs: [deletion] } });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: branches.id,
        exit: Exit.succeed({ batchId: second }),
      });
      yield* TestHost.settle;
      const finish = yield* next;
      assert.deepEqual(finish.payload, { batchId: second });
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: finish.id,
        values: [finishedDeletion("Succeeded")],
      });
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

test("retry only starts branch deletion and lost progress links to its batch", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props);
  scene
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .resolve(WaitForBatch, { _tag: "FinishedBatch", detail })
    .expectExact(startBatch({ _tag: "Targeted", runs: [deletion] }))
    .fail(StartBatch, new HubRequestUnconfirmed());
  assert(scene.query(Locator.text("may have applied")));

  scene.click(button("Try again")).fail(StartBatch, new HubRequestFailed({ message: "Refused" }));
  assert(scene.query(Locator.text("Refused")));
  assert(scene.query(Locator.text("Some results are unknown")));
  scene
    .click(button("Try again"))
    .resolve(StartBatch, second)
    .resolve(WaitForBatch, { _tag: "LostBatch", batchId: second, message: "Expired" });
  assert(scene.query(Locator.text("Expired")));
  assert.equal(
    scene.get(Locator.text("View in Activity")).attrs?.href,
    `/activity?batch=${second}`,
  );
  scene.click(button("Done")).emitted({ _tag: "Closed" });
});

test("a failed removal reports a skip and never submits branch deletion", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props);
  scene
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .resolve(WaitForBatch, {
      _tag: "FinishedBatch",
      detail: {
        batch: { ...detail.batch, counts: { ...detail.batch.counts, Succeeded: 0, Failed: 1 } },
        runs: detail.runs.map(({ run }): BatchDetail["runs"][number] => ({
          output: [],
          run: {
            ...run,
            state: {
              _tag: "Finished",
              startedAt: at,
              finishedAt: at,
              outcome: { _tag: "Failed", message: "Worktree changed" },
            },
          },
        })),
      },
    });
  assert(scene.query(Locator.text("Removed 0 worktrees and moved 0 branches")));
  assert(scene.query(Locator.text("Some were skipped")));
  scene.click(button("Done")).emitted({ _tag: "Closed" });
});

test("an interrupted deletion warns that unreported operations may have completed", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props)
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .resolve(WaitForBatch, { _tag: "FinishedBatch", detail })
    .resolve(StartBatch, second)
    .resolve(WaitForBatch, { _tag: "FinishedBatch", detail: finishedDeletion("Interrupted") });

  assert(scene.query(Locator.text("1 worktree")));
  assert(scene.query(Locator.text("0 branches")));
  assert(scene.query(Locator.text("Some results are unknown")));
  assert.equal(scene.query(Locator.text("Some were skipped")), undefined);
});

for (const outcome of ["Interrupted", "Omitted"] as const) {
  test(`a second removal that was ${outcome} stays in the summary after branch deletion`, () => {
    const other = {
      mainPath: "/src/other",
      path: "/src/other-topic",
      branch: "topic",
      sha: "topic-sha",
    };

    const worktrees = [worktree, other];

    const scene = HtmlScene.start(CleanUpWorktreesDialog, {
      machine,
      worktrees,
      finished: worktrees,
    });

    const interrupted: BatchDetail["runs"] = detail.runs.map(({ run }) => ({
      output: [],
      run: {
        ...run,
        id: RunId.make("aaaaaaaa-0000-4000-8000-000000000080"),
        path: other.mainPath,
        request: { ...removal.request, path: other.mainPath, worktree: other.path },
        state: {
          _tag: "Finished",
          startedAt: at,
          finishedAt: at,
          outcome: { _tag: "Interrupted" },
        },
      },
    }));

    scene
      .resolve(
        InspectWorktrees,
        new Map([
          [worktree.path, result],
          [
            other.path,
            { ...result, inspection: { ...inspected, path: other.path, branch: other.branch } },
          ],
        ]),
      )
      .click(button("Remove 2 worktrees and branches"))
      .resolve(StartBatch, batchId)
      .resolve(WaitForBatch, {
        _tag: "FinishedBatch",
        detail:
          outcome === "Omitted"
            ? detail
            : {
                batch: { ...detail.batch, counts: { ...detail.batch.counts, Interrupted: 1 } },
                runs: [...detail.runs, ...interrupted],
              },
      })
      .expectExact(startBatch({ _tag: "Targeted", runs: [deletion] }))
      .resolve(StartBatch, second)
      .resolve(WaitForBatch, { _tag: "FinishedBatch", detail: finishedDeletion("Succeeded") });
    assert(
      scene.query(
        Locator.text(outcome === "Omitted" ? "Some were skipped" : "Some results are unknown"),
      ),
    );
  });
}

test("a completed retry cannot settle an earlier unconfirmed branch request", () => {
  const scene = HtmlScene.start(CleanUpWorktreesDialog, props)
    .resolve(InspectWorktrees, new Map([[worktree.path, result]]))
    .click(remove)
    .resolve(StartBatch, batchId)
    .resolve(WaitForBatch, { _tag: "FinishedBatch", detail })
    .fail(StartBatch, new HubRequestUnconfirmed())
    .click(button("Try again"))
    .resolve(StartBatch, second)
    .resolve(WaitForBatch, { _tag: "FinishedBatch", detail: finishedDeletion("Succeeded") });

  assert(scene.query(Locator.text("Some results are unknown")));
});
