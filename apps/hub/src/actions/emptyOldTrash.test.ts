import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { fleetFrog } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { SharedRecord } from "@fleetfrog/protocol/domain/sharedArchive";
import { TrashId, type TrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../activity/activityStore.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { HubServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { inDays } from "../testClock.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ActionDispatcher } from "./actionDispatcher.ts";
import { emptyOldTrash, keepTrashEmptied } from "./emptyOldTrash.ts";

import type { Tier } from "@fleetfrog/protocol/domain/action";

const now = DateTime.nowUnsafe();

const trashedDaysAgo = (days: number): TrashedCheckout => ({
  id: TrashId.make(randomUUID()),
  originalPath: `/orchard-${days}`,
  identity: { _tag: "RootCommit", sha: "0123456789abcdef" },
  directoryName: "orchard",
  branch: "main",
  lastCommit: null,
  trashedAt: DateTime.subtract(now, { days }),
  sizeBytes: 4096,
  worktrees: [],
});

const setUp = Effect.gen(function* () {
  const machines = yield* MachineStore;
  const sessions = yield* AgentSessions;
  const activity = yield* ActivityStore;
  const sql = yield* SqlClient.SqlClient;
  const [spec] = demoMachines;
  assert(spec);

  yield* sql`delete from machines`;

  const addMachine = Effect.fnUntraced(function* (
    allowedTiers: ReadonlyArray<Tier>,
    items: ReadonlyArray<TrashedCheckout>,
    {
      firstReportedDaysAgo = 90,
      repositories = true,
      deletesArchives = false,
    }: {
      readonly firstReportedDaysAgo?: number;
      readonly repositories?: boolean;
      readonly deletesArchives?: boolean;
    } = {},
  ) {
    const id = MachineId.make(randomUUID());

    yield* machines.create({
      id,
      owner: null,
      purpose: null,
      features: { repositories, sessions: false },
      tokenHash: id,
      info: machineInfo(spec, now, "1.2.0"),
      discoveryRoots: [],
      pairedAt: now,
    });
    yield* machines.recordTrash({ machineId: id, items }).pipe(inDays(-firstReportedDaysAgo));

    const commands = yield* sessions.connect({
      machineId: id,
      capabilities: {
        allowedTiers,
        policyReadable: true,
        updatesItself: true,
        sharedArchive: true,
        deletesArchives,
      },
    });

    yield* FleetFeed.use((feed) => feed.invalidate);

    return { machineId: id, commands };
  });

  const deletions = activity.activeRuns({ role: "admin" }).pipe(
    Effect.map((runs) =>
      runs.map(({ id, machineId, request }) => {
        assert(request._tag === "Purge" && request.target._tag === "Checkout");

        return { runId: id, machineId, trashed: request.target.id };
      }),
    ),
  );

  return { addMachine, deletions };
});

const hub = HubServices.pipe(Layer.provide(testHubConfig({ demo: true })));

test(
  "deletes only what is old enough, once, where the machine allows it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine, deletions } = yield* setUp;
      const old = trashedDaysAgo(30);
      const { machineId } = yield* addMachine(["cleanup"], [old, trashedDaysAgo(29)]);
      yield* addMachine(["git"], [trashedDaysAgo(60)]);

      yield* emptyOldTrash(30);
      yield* emptyOldTrash(30);

      const started = yield* deletions;

      const batches = yield* ActivityStore.use((activity) =>
        activity.activeBatches({ role: "admin" }),
      );

      assert.match(started, [{ machineId, trashed: old.id }]);
      assert.match(batches, [{ requestedBy: fleetFrog }]);
    }).pipe(Effect.scoped, Effect.provide(hub)),
  ),
);

test(
  "keeps a checkout for the whole period when its machine's clock is behind, however often it's reported",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine, deletions } = yield* setUp;
      const trashed = trashedDaysAgo(8);
      const { machineId } = yield* addMachine(["cleanup"], [trashed], { firstReportedDaysAgo: 0 });

      yield* emptyOldTrash(7);
      yield* emptyOldTrash(7).pipe(inDays(6));
      assert.deepEqual(yield* deletions, []);

      yield* MachineStore.use((machines) =>
        machines.recordTrash({ machineId, items: [trashedDaysAgo(0), trashed] }),
      ).pipe(inDays(6));
      yield* FleetFeed.use((feed) => feed.invalidate);

      yield* emptyOldTrash(7).pipe(inDays(7));
      assert.match(yield* deletions, [{ machineId, trashed: trashed.id }]);
    }).pipe(Effect.scoped, Effect.provide(hub)),
  ),
);

test(
  "deletes nothing on a machine whose repositories are off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine, deletions } = yield* setUp;
      yield* addMachine(["cleanup"], [trashedDaysAgo(30)], { repositories: false });

      yield* emptyOldTrash(7);
      assert.deepEqual(yield* deletions, []);
    }).pipe(Effect.scoped, Effect.provide(hub)),
  ),
);

test(
  "leaves a copy the machine wouldn't delete for a month instead of asking again and again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine, deletions } = yield* setUp;
      const { machineId } = yield* addMachine(["cleanup"], [trashedDaysAgo(8)]);

      yield* emptyOldTrash(7);
      const [first] = yield* deletions;
      assert(first);

      const dispatcher = yield* ActionDispatcher;
      yield* dispatcher.receive({ machineId, runId: first.runId, update: { _tag: "Started" } });
      yield* dispatcher.receive({
        machineId,
        runId: first.runId,
        update: {
          _tag: "Finished",
          outcome: { _tag: "Failed", message: "A worktree still uses this checkout." },
          output: [],
        },
      });

      yield* emptyOldTrash(7).pipe(inDays(29));
      assert.deepEqual(yield* deletions, []);

      yield* emptyOldTrash(7).pipe(inDays(31));
      assert.match(yield* deletions, [{ trashed: first.trashed }]);
    }).pipe(Effect.scoped, Effect.provide(hub)),
  ),
);

test(
  "deletes nothing until it's turned on, and cancels what it started when it's turned off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine, deletions } = yield* setUp;
      const { commands } = yield* addMachine(["cleanup"], [trashedDaysAgo(8)]);
      const automation = yield* AutomationStore;

      const nextCommand = commands.pipe(
        Stream.filter(({ _tag }) => _tag === "RunAction" || _tag === "CancelAction"),
        Stream.take(1),
        Stream.runCollect,
      );

      yield* Effect.forkScoped(keepTrashEmptied);
      yield* automation.update({ updateAgents: true });
      assert.deepEqual(yield* deletions, []);

      yield* automation.update({ emptyTrashDays: 7 });
      const [started] = yield* nextCommand;
      assert(started?._tag === "RunAction");

      yield* automation.update({ emptyTrashDays: null });
      assert.deepEqual(yield* nextCommand, [{ _tag: "CancelAction", runId: started.runId }]);
    }).pipe(Effect.scoped, Effect.provide(hub)),
  ),
);

const competingArchiveActions = (readded: boolean) =>
  liveEffect(() =>
    Effect.gen(function* () {
      const { addMachine } = yield* setUp;
      const dispatcher = yield* ActionDispatcher;
      const sql = yield* SqlClient.SqlClient;
      const activity = yield* ActivityStore;
      const active = activity.activeRuns({ role: "admin" });
      const original = trashedDaysAgo(8);
      const { machineId: savedBy } = yield* addMachine(["cleanup"], [original]);
      let source = savedBy;

      if (readded) {
        yield* MachineStore.use((machines) => machines.remove(savedBy));
        source = (yield* addMachine(["cleanup"], [original])).machineId;
      }

      const { machineId: other } = yield* addMachine(["cleanup"], [trashedDaysAgo(9)], {
        deletesArchives: true,
      });

      const record = {
        id: randomUUID(),
        share: randomUUID(),
        originalPath: readded ? original.originalPath : "/orchard-9",
        archivedAt: now,
        review: {
          beforeBytes: 8,
          keptBytes: 8,
          files: 1,
          excluded: [],
          kept: [],
          fingerprint: "a".repeat(64),
        },
        filesHash: "b".repeat(64),
        bundleHash: "c".repeat(64),
        storedBytes: 10,
      };

      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(SharedRecord))(record);
      yield* sql`insert into shared_archives (id,run_id,source_machine_id,source_machine,share,record_json,archived_at)
        values (${record.id},'saved',${savedBy},'desk',${record.share},${encoded},now())`;

      const remove = dispatcher.start(
        {
          _tag: "Targeted",
          runs: [{ machineId: other, request: { _tag: "DeleteArchive", record } }],
        },
        null,
      );

      yield* emptyOldTrash(7);
      const purges = yield* active;
      assert.equal(purges.length, 2);
      const sourcePurge = purges.find((run) => run.machineId === source);
      assert(sourcePurge);
      yield* remove;
      assert.equal((yield* active).length, 2);

      const interrupt = (machineId: MachineId, runId: typeof sourcePurge.id) =>
        dispatcher.receive({
          machineId,
          runId,
          update: { _tag: "Finished", outcome: { _tag: "Interrupted" }, output: [] },
        });

      yield* interrupt(source, sourcePurge.id);
      yield* remove;
      const deletion = (yield* active).find((run) => run.request._tag === "DeleteArchive");
      assert(deletion);
      yield* dispatcher.receive({
        machineId: other,
        runId: deletion.id,
        update: { _tag: "Started" },
      });
      const latest = activity.latestRuns({ role: "admin" });
      const before = yield* latest;
      yield* emptyOldTrash(7);
      assert.deepEqual(yield* latest, before);
      assert.equal(
        (yield* active).some((run) => run.machineId === source),
        false,
      );
      yield* dispatcher.start(
        {
          _tag: "Targeted",
          runs: [
            {
              machineId: source,
              request: { _tag: "Purge", target: { _tag: "Checkout", id: original.id } },
            },
          ],
        },
        null,
      );
      assert.equal(
        (yield* active).some((run) => run.machineId === source),
        false,
      );
      yield* interrupt(other, deletion.id);
      yield* emptyOldTrash(7);
      assert.equal(
        (yield* active).some((run) => run.machineId === source),
        true,
      );
    }).pipe(Effect.scoped, Effect.provide(hub)),
  );

test(
  "scheduled Trash cleanup and deletion on another machine exclude each other only for the source machine",
  competingArchiveActions(false),
);

test(
  "Trash cleanup and archive deletion block each other after the source is added as a new machine",
  competingArchiveActions(true),
);
