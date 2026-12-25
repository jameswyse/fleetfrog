import { randomUUID } from "node:crypto";

import { Clock, DateTime, Duration, Effect, Layer, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { fleetFrog } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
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

const inDays = (days: number) =>
  Effect.updateService(Clock.Clock, (clock): Clock.Clock => {
    const millis = () => clock.currentTimeMillisUnsafe() + Duration.toMillis(Duration.days(days));

    return {
      currentTimeMillisUnsafe: millis,
      currentTimeMillis: Effect.sync(millis),
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: clock.monotonicTimeNanos,
      sleep: (duration) => clock.sleep(duration),
    };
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
    }: { readonly firstReportedDaysAgo?: number; readonly repositories?: boolean } = {},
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
      capabilities: { allowedTiers, policyReadable: true, updatesItself: true },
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

      yield* ActionDispatcher.use((dispatcher) =>
        dispatcher.receive({
          machineId,
          runId: first.runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Failed", message: "A worktree still uses this checkout." },
            output: [],
          },
        }),
      );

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
