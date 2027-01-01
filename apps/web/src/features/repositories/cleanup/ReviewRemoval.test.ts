import { Effect, Fiber, Predicate, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Component } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { rememberResult } from "../../actions/shownResult.ts";
import { StartBatch } from "../../actions/StartBatch.ts";
import { machine, repository } from "../../actions/testActionTargets.ts";
import { batchId, button } from "../../cleanup/testCleanupDialog.ts";
import { clean, inspected, removal, worktree } from "../../cleanup/testInspections.ts";
import {
  awaitSubmission,
  settled,
  focusProgress,
  completedRow,
  checkFolders,
  CheckFolders,
  ReviewRemoval,
} from "./ReviewRemoval.ts";
import { reviewRun, type Choice } from "./selection.ts";

const tree: Choice = {
  id: "tree",
  machineId: machine.id,
  machine: "studio",
  mac: true,
  repo: repository.label,
  path: worktree.path,
  main: worktree.mainPath,
  target: {
    repositoryKey: repository.key,
    folderId: "measured",
    branch: worktree.branch,
    commit: worktree.sha,
  },
  saving: 4096,
  folders: [],
};

const main = { ...tree, id: "main", path: tree.main, saving: 0 };

test("only inspected worktrees can be submitted and a lost reply leaves an audit link", () => {
  const scene = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [tree, main],
  });

  const result = { _tag: "WorktreeInspected", inspection: inspected } as const;
  assert.equal(scene.get(button("Checking 0 of 2…")).attrs?.disabled, "");
  scene.resolve(CheckFolders, [
    result,
    { _tag: "Inspected", inspection: { ...clean, stashes: 1 } },
  ]);
  assert(scene.query(Locator.text("Has stashes")));
  assert.deepEqual(reviewRun(tree, result), { ...removal, target: tree.target });
  const confirm = button("Delete 1 worktree");
  scene
    .click(confirm)
    .fail(StartBatch, new HubRequestUnconfirmed())
    .resolve(focusProgress, { found: true });
  assert(!scene.query(confirm));
  assert(
    scene
      .get(Locator.text("View in the audit log"))
      .attrs?.href?.startsWith("/settings/audit-log?batch="),
  );
  const href = scene.get(Locator.text("View in the audit log")).attrs?.href;
  scene.keepPending("detail").click(Locator.text("Close"));
  const closed = scene.current.emitted[0];
  assert(closed?.submitted && closed.watch);
  assert.equal(href, "/settings/audit-log?batch=" + closed.watch);
  assert.deepEqual(closed.completed, []);
});

test("a finished review remembers that its result was shown", () => {
  const batch = {
    id: batchId,
    kind: "CleanUp",
    scope: { _tag: "All" },
    requestedAt: machine.pairedAt,
    finishedAt: null,
    counts: {
      Queued: 0,
      Running: 1,
      Succeeded: 0,
      Failed: 0,
      Skipped: 0,
      Cancelled: 0,
      Interrupted: 0,
      MachineOffline: 0,
    },
    machineNames: ["studio"],
    requestedBy: null,
  } as const;

  const scene = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [tree],
  })
    .resolve(CheckFolders, [{ _tag: "WorktreeInspected", inspection: inspected }])
    .click(button("Delete 1 worktree"))
    .resolve(StartBatch, batchId)
    .resolve(focusProgress, { found: true })
    .loaded("detail", { _tag: "Ready", value: { batch, runs: [] } });

  scene.loaded("detail", {
    _tag: "Ready",
    value: { batch: { ...batch, finishedAt: machine.pairedAt }, runs: [] },
  });
  scene.resolve(rememberResult, Component.noop);
  assert(scene.query(button("Back to list")));
});

test("the confirmation counts each action and excludes folders that must be kept", () => {
  const kept = { ...tree, id: "kept", path: "/src/kept" };
  const inspectedMain = { _tag: "Inspected", inspection: clean } as const;
  const failed = { _tag: "Failed", message: "Folder changed" } as const;

  const mixed = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [tree, main, kept],
  });

  mixed.resolve(CheckFolders, [
    { _tag: "WorktreeInspected", inspection: inspected },
    inspectedMain,
    failed,
  ]);
  assert(mixed.query(button("Delete 1 and move 1 to Trash")));
  assert(mixed.query(Locator.text("Folder changed")));

  const trash = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [main, kept],
  });

  trash.resolve(CheckFolders, [inspectedMain, failed]);
  assert(trash.query(button("Move 1 main copy to Trash")));
});

test("the review names clones that moving a main copy would break", () => {
  const scene = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [main],
  });

  const borrowingClones = { items: ["/a", "/b", "/c", "/d", "/e", "/f"], total: 1200 };
  const inspection = { ...clean, borrowingClones };
  scene.resolve(CheckFolders, [{ _tag: "Inspected", inspection }]);

  assert(
    scene.query(
      Locator.text(
        "This breaks 1,200 other clones that borrow its Git history, until you restore it: /a, /b, /c, /d, /e and 1,195 more",
      ),
    ),
  );
  assert(scene.query(button("Move 1 main copy to Trash")));
});

test("reviewing 120 copies across three machines shows the last path and clears only measured folders", () => {
  const items = Array.from({ length: 120 }, (_, index) => ({
    ...tree,
    id: String(index),
    machineId: MachineId.make("aaaaaaaa-0000-4000-8000-00000000000" + String(index % 3)),
    machine: "laptop-" + String(index % 3),
    path: "/src/" + String(index),
    folders: [
      { path: "packages/" + String(index) + "/dist", stamp: "original" },
      { path: "target", stamp: "target" },
    ] as const,
  }));

  const scene = HtmlScene.start(ReviewRemoval, { machines: [machine], builds: true, items });
  const last = items[119];
  assert(last);
  assert(scene.query(Locator.text(last.path)));
  assert(scene.query(Locator.text("packages/119/dist/")));

  const results = items.map(
    ({ path }) => ({ _tag: "WorktreeInspected", inspection: { ...inspected, path } }) as const,
  );

  scene.resolve(CheckFolders, results);
  assert.deepEqual(reviewRun(last, results[119]), {
    machineId: last.machineId,
    target: last.target,
    request: { _tag: "ClearRebuildable", path: last.path, folders: last.folders },
  });
  scene
    .click(button("Delete 240 build folders"))
    .resolve(StartBatch, batchId)
    .resolve(focusProgress, { found: true });
  assert(scene.query(Locator.text("View in the audit log")));
});

test(
  "one unresponsive machine can't hold up checks on the others",
  testEffect(() =>
    Effect.gen(function* () {
      const other = MachineId.make("bbbbbbbb-0000-4000-8000-000000000000");

      const items = Array.from({ length: 120 }, (_, i) => ({
        ...tree,
        path: "/src/" + String(i),
        machineId: i < 60 ? tree.machineId : other,
      }));

      const ready = { _tag: "WorktreeInspected", inspection: inspected } as const;

      const checking = yield* checkFolders(items, (item) =>
        item.machineId === other ? Effect.delay(Effect.succeed(ready), "2 seconds") : Effect.never,
      ).pipe(Stream.runCollect, Effect.forkChild);

      yield* TestClock.adjust("61 seconds");
      const updates = yield* Fiber.join(checking);
      assert(updates.some((rows) => rows[0] === null && rows[60]?._tag === "WorktreeInspected"));
      const results = updates.at(-1);
      assert(results);
      assert.equal(results.length, 120);
      assert(results.slice(0, 60).every((result) => result?._tag === "Failed"));
      assert(results.slice(60).every((result) => result?._tag === "WorktreeInspected"));
    }),
  ),
);

test("an interrupted deletion can still finish after the agent reconnects", () => {
  const finished = { _tag: "Finished", startedAt: null, finishedAt: machine.pairedAt } as const;
  assert.equal(
    completedRow({ ...finished, outcome: { _tag: "Interrupted" } }).status,
    "Unconfirmed",
  );
  assert.equal(completedRow({ ...finished, outcome: { _tag: "Cancelled" } }).status, "Kept");
  assert.deepEqual(
    completedRow({ ...finished, outcome: { _tag: "Failed", message: "Disk is read-only" } }),
    { status: "Failed", reason: "Disk is read-only" },
  );
});

test("a worktree warning covers all ignored files and only authorises the reviewed snapshot", () => {
  const ignored = {
    total: 107,
    items: [".env", "local", "secrets", "fourth"].map((path) => ({ path, sizeBytes: 12 })),
  };

  const old = { _tag: "WorktreeInspected", inspection: { ...inspected, ignored } } as const;
  assert.equal(reviewRun(tree, old), "Update the agent to review ignored files");
  const result = { ...old, inspection: { ...old.inspection, ignoredStamp: "snapshot" } };

  const scene = HtmlScene.start(ReviewRemoval, {
    machines: [machine],
    builds: false,
    items: [tree],
  });

  scene.resolve(CheckFolders, [result]);
  assert(
    scene.query(Locator.text("Also deletes 107 ignored files, including .env, local, secrets.")),
  );
  assert.deepEqual(reviewRun(tree, result), {
    ...removal,
    target: { ...tree.target, reviewedIgnoredStamp: "snapshot" },
  });

  const empty = reviewRun(tree, {
    ...result,
    inspection: { ...result.inspection, ignored: { total: 0, items: [] } },
  });

  assert(!Predicate.isString(empty) && empty.target.reviewedIgnoredStamp === "snapshot");
  assert.equal(
    reviewRun(main, { _tag: "Inspected", inspection: { ...clean, ignored } }),
    "Move .env somewhere safe first",
  );
});

test(
  "following a pending cleanup waits for the batch to exist and allows a late agent result",
  testEffect(() =>
    Effect.gen(function* () {
      let committed = false;

      const detail = Stream.suspend(() =>
        committed ? Stream.make("found") : Stream.fail({ _tag: "BatchNotFound" } as const),
      );

      const reading = yield* awaitSubmission(detail).pipe(Stream.runCollect, Effect.forkChild);
      yield* TestClock.adjust("30 seconds");
      committed = true;
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(yield* Fiber.join(reading), ["found"]);

      const counts = {
        Queued: 0,
        Running: 0,
        Succeeded: 0,
        Failed: 0,
        Skipped: 0,
        Cancelled: 0,
        Interrupted: 1,
        MachineOffline: 0,
      };

      assert(!settled({ finishedAt: machine.pairedAt, counts }));
      assert(
        settled({
          finishedAt: machine.pairedAt,
          counts: { ...counts, Interrupted: 0, Succeeded: 1 },
        }),
      );
    }),
  ),
);
