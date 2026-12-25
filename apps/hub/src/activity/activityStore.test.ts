import { DateTime, Effect, Layer } from "effect";
import { assert, describe, test } from "ubqtest";

import { BatchId, everyActivity, RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { ActivityStore } from "./activityStore.ts";
import { AuditLog } from "./auditLog.ts";

import type { NonEmptyReadonlyArray } from "effect/Array";

import type { ActionOutcome, ActionRequest } from "@fleetfrog/protocol/domain/action";
import type { ActivityFilter, ActivityPage, Actor } from "@fleetfrog/protocol/domain/activity";

import type { NewRun } from "./activityStore.ts";

const TestStore = Layer.merge(ActivityStore.layer, AuditLog.layer).pipe(
  Layer.provideMerge(TestDatabase),
);

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
const laptop = MachineId.make("bbbbbbbb-0000-4000-8000-000000000000");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 26, 12, minute));
const anyone = { userId: null, role: "admin" } as const;
let nextId = 0;

function id() {
  nextId += 1;

  return `00000000-0000-4000-8000-${String(nextId).padStart(12, "0")}`;
}

function newRun(options: {
  readonly machineId: MachineId;
  readonly path: string;
  readonly outcome?: ActionOutcome;
}) {
  return {
    id: RunId.make(id()),
    machineId: options.machineId,
    machineName: options.machineId === studio ? "Studio" : "Laptop",
    repositoryKey: RepositoryKey.make("remote:github.com/acme/shop"),
    repositoryName: "shop",
    path: options.path,
    request: { _tag: "Fetch", path: options.path },
    outcome: options.outcome ?? null,
  } satisfies NewRun;
}

const fetched: ActionOutcome = { _tag: "Succeeded", result: { _tag: "Fetched" } };

const recordBatch = (
  minute: number,
  runs: NonEmptyReadonlyArray<NewRun>,
  requestedBy: Actor = null,
) =>
  ActivityStore.use((store) => {
    const batchId = BatchId.make(id());

    return store
      .createBatch({
        id: batchId,
        kind: runs[0].request._tag,
        scope: { _tag: "All" },
        requestedAt: at(minute),
        requestedBy,
        runs,
      })
      .pipe(Effect.as({ batchId, runs }));
  });

describe("ActivityStore", () => {
  test(
    "settles a batch only once its last run finishes",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;

        const offline = newRun({
          machineId: laptop,
          path: "/a",
          outcome: { _tag: "MachineOffline" },
        });

        const sent = newRun({ machineId: studio, path: "/b" });

        const replayed = newRun({
          machineId: laptop,
          path: "/replayed",
          outcome: { _tag: "Interrupted" },
        });

        const { batchId } = yield* recordBatch(0, [offline, sent, replayed]);
        yield* store.markFinished({
          runId: replayed.id,
          machineId: laptop,
          outcome: fetched,
          output: [],
          at: at(3),
        });
        const run = { runId: sent.id, machineId: studio };

        assert.deepEqual(
          (yield* store.activeBatches(anyone)).map(({ id: active }) => active),
          [batchId],
        );

        yield* store.markStarted({ ...run, at: at(1) });
        yield* store.markProgress({ ...run, line: "Receiving objects: 43%" });

        assert.match((yield* store.activeRuns(anyone))[0]?.state, {
          _tag: "Running",
          progress: "Receiving objects: 43%",
        });

        yield* store.markFinished({ ...run, outcome: fetched, output: ["done"], at: at(2) });

        assert.deepEqual(yield* store.activeBatches(anyone), []);
        const { batch, runs } = yield* store.batch(batchId, anyone);
        assert.match(batch, {
          finishedAt: at(3),
          counts: { MachineOffline: 1, Succeeded: 2, Queued: 0, Running: 0 },
        });
        assert.deepEqual(runs.find(({ run: { id: found } }) => found === sent.id)?.output, [
          "done",
        ]);
      }).pipe(Effect.provide(TestStore)),
    ),
  );

  test(
    "ignores a report from a machine that isn't running the run",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;
        const sent = newRun({ machineId: studio, path: "/b" });

        yield* recordBatch(0, [sent]);

        assert.equal(
          yield* store.markFinished({
            runId: sent.id,
            machineId: laptop,
            outcome: fetched,
            output: [],
            at: at(1),
          }),
          false,
        );
        assert.deepEqual(
          (yield* store.activeRuns(anyone)).map(({ id: active }) => active),
          [sent.id],
        );
      }).pipe(Effect.provide(TestStore)),
    ),
  );

  test(
    "keeps each checkout's newest result, ignoring offline machines",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;
        const older = newRun({ machineId: studio, path: "/shop", outcome: fetched });
        const newer = newRun({ machineId: studio, path: "/shop" });

        yield* recordBatch(0, [older]);
        yield* recordBatch(5, [newer]);
        yield* store.markFinished({
          runId: newer.id,
          machineId: studio,
          outcome: { _tag: "Failed", message: "no network" },
          output: [],
          at: at(6),
        });
        yield* recordBatch(9, [
          newRun({ machineId: studio, path: "/shop", outcome: { _tag: "MachineOffline" } }),
        ]);

        assert.deepEqual(
          (yield* store.latestRuns(anyone)).map(({ id: latest }) => latest),
          [newer.id],
        );
      }).pipe(Effect.provide(TestStore)),
    ),
  );

  test(
    "keeps the result for a trashed copy when something newer happens where it used to be",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;

        const failed: ActionOutcome = { _tag: "Failed", message: "A worktree still uses it." };
        const purged: ActionOutcome = { _tag: "Succeeded", result: { _tag: "Purged" } };
        const target = { _tag: "Checkout" as const, id: TrashId.make(id()) };
        const other = { _tag: "Checkout" as const, id: TrashId.make(id()) };

        const run = (request: ActionRequest, outcome: ActionOutcome): NewRun => ({
          ...newRun({ machineId: studio, path: "/shop", outcome }),
          request,
        });

        const stuck = run({ _tag: "Purge", target }, failed);
        const deleted = run({ _tag: "Purge", target: other }, purged);
        const restore = run({ _tag: "Restore", target }, failed);
        const newClone = newRun({ machineId: studio, path: "/shop", outcome: fetched });
        yield* recordBatch(0, [stuck]);
        yield* recordBatch(1, [deleted]);
        yield* recordBatch(2, [restore]);
        yield* recordBatch(3, [newClone]);

        assert.deepEqual(
          new Set((yield* store.latestRuns(anyone)).map(({ id: latest }) => latest)),
          new Set([stuck.id, deleted.id, newClone.id]),
        );
      }).pipe(Effect.provide(TestStore)),
    ),
  );

  test(
    "pages history newest first and filters it by machine and outcome",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;
        const denied: ActionOutcome = { _tag: "Failed", message: "denied" };

        const first = yield* recordBatch(1, [
          newRun({ machineId: studio, path: "/a", outcome: fetched }),
        ]);

        const second = yield* recordBatch(2, [
          newRun({ machineId: studio, path: "/a", outcome: denied }),
        ]);

        const third = yield* recordBatch(3, [
          newRun({ machineId: laptop, path: "/a", outcome: fetched }),
        ]);

        const fourth = yield* recordBatch(4, [
          newRun({ machineId: studio, path: "/a", outcome: fetched }),
          newRun({ machineId: laptop, path: "/a", outcome: denied }),
        ]);

        const batchIds = (page: ActivityPage) =>
          page.entries.map((entry) => (entry._tag === "Batch" ? entry.batch.id : null));

        const matching = (filter: Partial<ActivityFilter>) =>
          store
            .activity({ reader: anyone, filter: { ...everyActivity, ...filter }, limit: 10 })
            .pipe(Effect.map(batchIds));

        const page = yield* store.activity({ reader: anyone, filter: everyActivity, limit: 2 });

        assert.deepEqual(batchIds(page), [fourth.batchId, third.batchId]);
        assert.equal(page.hasMore, true);
        assert.deepEqual(page.entries[0]?._tag === "Batch" && page.entries[0].batch.machineNames, [
          "Laptop",
          "Studio",
        ]);
        assert.deepEqual(yield* matching({ outcomes: ["Failed"] }), [
          fourth.batchId,
          second.batchId,
        ]);
        assert.deepEqual(yield* matching({ outcomes: ["Failed", "Succeeded"] }), [
          fourth.batchId,
          third.batchId,
          second.batchId,
          first.batchId,
        ]);
        assert.deepEqual(yield* matching({ machineIds: [laptop] }), [
          fourth.batchId,
          third.batchId,
        ]);
        assert.deepEqual(yield* matching({ machineIds: [studio], outcomes: ["Failed"] }), [
          second.batchId,
        ]);
      }).pipe(Effect.provide(TestStore)),
    ),
  );

  test(
    "records who started each batch and made each change",
    testEffect(() =>
      Effect.gen(function* () {
        const store = yield* ActivityStore;
        const audit = yield* AuditLog;
        const ada = { userId: UserId.make("cccccccc-0000-4000-8000-000000000000"), name: "Ada" };

        yield* recordBatch(1, [newRun({ machineId: studio, path: "/a" })], ada);
        yield* audit.record({ _tag: "PollingChanged", patch: defaultPollingSettings }, ada);
        yield* audit.record(
          { _tag: "MachineRenamed", machineId: studio, from: "a", to: "b" },
          null,
        );

        const page = yield* store.activity({
          reader: anyone,
          filter: everyActivity,
          limit: 10,
        });

        assert.deepEqual(
          page.entries.map((entry) =>
            entry._tag === "Batch" ? entry.batch.requestedBy : entry.by,
          ),
          [ada, null, ada],
        );
      }).pipe(Effect.provide(TestStore)),
    ),
  );
});

test(
  "closes a batch when machines finish concurrently",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ActivityStore;

      const { runs } = yield* recordBatch(0, [
        newRun({ machineId: studio, path: "/a" }),
        newRun({ machineId: laptop, path: "/b" }),
      ]);

      const finish = (run: NewRun) =>
        store.markFinished({
          runId: run.id,
          machineId: run.machineId,
          outcome: fetched,
          output: [],
          at: at(1),
        });

      assert(runs[1]);

      yield* overlapWrites(finish(runs[0]), finish(runs[1]));
      assert.deepEqual(yield* store.activeBatches(anyone), []);
    }).pipe(Effect.scoped, Effect.provide(TestStore)),
  ),
);

test(
  "records a fleet-wide batch across two large inventories",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ActivityStore;

      const { batchId } = yield* recordBatch(0, [
        newRun({ machineId: studio, path: "/first" }),
        ...Array.from({ length: 5957 }, (_, index) =>
          newRun({ machineId: index % 2 === 0 ? studio : laptop, path: `/repo/${index}` }),
        ),
      ]);

      assert.equal((yield* store.unfinished({ _tag: "Batch", batchId })).length, 5958);
    }).pipe(Effect.provide(TestStore)),
  ),
);
