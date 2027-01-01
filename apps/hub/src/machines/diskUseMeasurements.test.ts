import { DateTime, Deferred, Effect, Fiber, Layer, Queue, Schedule, Stream } from "effect";
import { SqlClient, Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AgentSessions } from "../agents/agentSessions.ts";
import { TestAgentSessions } from "../agents/testAgentSessions.ts";
import { DiskUseMeasurements } from "./diskUseMeasurements.ts";
import { MachineStore } from "./machineStore.ts";

import type { DiskUse } from "@fleetfrog/protocol/domain/diskUse";

const machineId = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
const at = DateTime.makeUnsafe("2026-09-26T00:00:00.000Z");

const diskUse = (bytes: number): DiskUse => ({
  measuredAt: at,
  disk: { name: "/", holdsHome: true, totalBytes: 900, freeBytes: 300, purgeableBytes: 0 },
  sharesBlocks: false,
  groups: [{ kind: "sessions", bytes, incomplete: true, parts: [{ name: "Codex", bytes }] }],
  checkouts: [
    { path: "/work/pump", bytes, rebuildableBytes: 0, changedAt: null, incomplete: false },
  ],
});

const connect = Effect.fnUntraced(function* (
  { measuresDiskUse }: { measuresDiskUse: boolean } = { measuresDiskUse: true },
) {
  const sessions = yield* AgentSessions;

  const commands = yield* sessions.connect({
    machineId,
    capabilities: {
      allowedTiers: [],
      policyReadable: true,
      updatesItself: false,
      measuresDiskUse,
    },
  });

  return yield* commands.pipe(
    Stream.filter((command) => command._tag !== "Configure"),
    Stream.toQueue({ capacity: "unbounded" }),
  );
});

const connectPump = Effect.gen(function* () {
  yield* MachineStore.use((machines) =>
    machines.create({
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      id: machineId,
      tokenHash: "hash",
      info: {
        hostname: "pump",
        prettyName: null,
        platform: "linux",
        homeDirectory: "/home/kit",
        agentVersion: "1.0.0",
        agentRuntime: "rust",
        githubCli: { _tag: "Unavailable", reason: "" },
        system: null,
      },
      discoveryRoots: [],
      pairedAt: at,
    }),
  );

  return yield* connect();
});

const nextMeasuring = Effect.fnUntraced(function* (commands: Effect.Success<typeof connectPump>) {
  const command = yield* Queue.take(commands);
  assert(command._tag === "MeasureDiskUse");

  return command.requestId;
});

const watchedStates = DiskUseMeasurements.use(({ watch }) =>
  watch(machineId).pipe(
    Stream.map(({ latest, measurement }) => [measurement._tag, latest?.groups[0]?.bytes ?? null]),
    Stream.toQueue({ capacity: "unbounded" }),
  ),
);

const report = Effect.fnUntraced(function* (requestId: string, bytes: number) {
  const measurements = yield* DiskUseMeasurements;
  yield* measurements.receive({
    machineId,
    requestId,
    result: { _tag: "Measured", use: diskUse(bytes) },
  });
});

const layer = DiskUseMeasurements.layer.pipe(Layer.provideMerge(TestAgentSessions));

test(
  "keeps the last measurement while a new one runs, and ignores one that was stopped",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const states = yield* watchedStates;

      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);

      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      yield* report(yield* nextMeasuring(commands), 40);
      assert.deepEqual(yield* Queue.take(states), ["Idle", 40]);

      yield* measurements.measure(machineId);
      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", 40]);

      const stopped = yield* nextMeasuring(commands);

      yield* measurements.stop(machineId);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
      assert.deepEqual(yield* Queue.take(states), ["Idle", 40]);

      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", 40]);
      yield* report(stopped, 50);
      yield* report(yield* nextMeasuring(commands), 60);
      assert.deepEqual(yield* Queue.take(states), ["Idle", 60]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "keeps measuring when a stopped measurement finishes saving",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const states = yield* watchedStates;
      const locked = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();

      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);

      const lock = yield* sql`lock table disk_use in exclusive mode`.pipe(
        Effect.andThen(Deferred.succeed(locked, undefined)),
        Effect.andThen(Deferred.await(released)),
        sql.withTransaction,
        Effect.forkChild,
      );

      yield* Deferred.await(locked);

      const saving = yield* report(yield* nextMeasuring(commands), 40).pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* measurements.stop(machineId);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
      yield* measurements.measure(machineId);
      yield* Deferred.succeed(released, undefined);
      yield* Fiber.join(lock);
      yield* Fiber.join(saving);
      yield* report(yield* nextMeasuring(commands), 60);

      const [last] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);

      assert.equal(last?.latest?.groups[0]?.bytes, 60);
      assert.equal(last?.measurement._tag, "Idle");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "an interrupted measurement restarts on reconnect and ignores the previous agent's report",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      const states = yield* watchedStates;

      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.measure(machineId);
      const first = yield* nextMeasuring(commands);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      yield* sessions.disconnect(machineId);

      const resumed = yield* connect();
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      const retry = yield* nextMeasuring(resumed);
      assert.notEqual(first, retry);
      yield* measurements.receive({
        machineId,
        requestId: first,
        result: { _tag: "Failed", message: "Stopped" },
      });
      yield* measurements.receive({
        machineId,
        requestId: retry,
        result: { _tag: "Measured", use: diskUse(70) },
      });
      assert.deepEqual(yield* Queue.take(states), ["Idle", 70]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "replacing an agent retries once and stopping while offline cancels the next retry",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      yield* measurements.measure(machineId);
      const first = yield* nextMeasuring(commands);
      const replacement = yield* connect();
      assert.notEqual(yield* nextMeasuring(replacement), first);
      yield* sessions.disconnect(machineId);
      yield* measurements.stop(machineId);
      const resumed = yield* connect();
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(resumed))._tag, "Refresh");
      const [state] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(state?.measurement._tag, "Idle");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "an older agent cannot restart a measurement and never receives the command",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const states = yield* watchedStates;
      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.measure(machineId);
      yield* nextMeasuring(commands);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      const older = yield* connect({ measuresDiskUse: false });
      assert.deepEqual(yield* Queue.take(states), ["Failed", null]);
      yield* AgentSessions.use((sessions) => sessions.refresh([machineId]));
      assert.equal((yield* Queue.take(older))._tag, "Refresh");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "a measurement stops after two restarts and a new request has its own retry limit",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const states = yield* watchedStates;
      const commands = yield* connectPump;
      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.measure(machineId);
      yield* nextMeasuring(commands);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);

      for (let retry = 0; retry < 2; retry++) {
        yield* sessions.disconnect(machineId);
        yield* nextMeasuring(yield* connect());
        assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      }

      yield* sessions.disconnect(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Failed", null]);
      const back = yield* connect();
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(back))._tag, "Refresh");

      yield* measurements.measure(machineId);
      yield* nextMeasuring(back);
      yield* nextMeasuring(yield* connect());
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "a delayed write from the previous connection cannot overwrite the completed retry",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      yield* measurements.measure(machineId);

      const old = yield* report(yield* nextMeasuring(commands), 40).pipe(
        Effect.provideService(Statement.CurrentTransformer, (statement) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(statement),
          ),
        ),
        Effect.forkChild,
      );

      yield* Deferred.await(entered);
      const retry = yield* nextMeasuring(yield* connect());
      yield* report(retry, 70);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(old);

      const [state] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(state?.measurement._tag, "Idle");
      assert.equal(state?.latest?.groups[0]?.bytes, 70);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "the first idle report after a day starts one measurement, even after a hub restart",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const sql = yield* SqlClient.SqlClient;
      const commands = yield* connectPump;

      const recent = {
        ...diskUse(30),
        measuredAt: DateTime.subtract(yield* DateTime.now, { hours: 23, minutes: 59, seconds: 58 }),
      };

      yield* sql`insert into disk_use(machine_id, measurement_json) values (${machineId}, ${JSON.stringify(recent)})`;
      yield* measurements.updateReadiness(machineId, true);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      yield* TestClock.adjust("2 seconds");
      yield* measurements.updateReadiness(machineId, false);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      yield* measurements.updateReadiness(machineId, true);
      const request = yield* nextMeasuring(commands);
      yield* measurements.updateReadiness(machineId, true);
      yield* report(request, 70);
      yield* measurements.updateReadiness(machineId, true);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "losing power or becoming busy interrupts only background work, and Stop cancels it for the day",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      yield* measurements.updateReadiness(machineId, true);
      const initial = yield* nextMeasuring(commands);
      yield* measurements.updateReadiness(machineId, false);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
      yield* report(initial, 10);
      yield* measurements.updateReadiness(machineId, true);
      assert.notEqual(yield* nextMeasuring(commands), initial);
      yield* measurements.stop(machineId);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
      yield* measurements.updateReadiness(machineId, true);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      yield* measurements.measure(machineId);
      const manual = yield* nextMeasuring(commands);
      yield* measurements.updateReadiness(machineId, false);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      yield* report(manual, 80);
      const [state] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(state?.latest?.groups[0]?.bytes, 80);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "reconnecting waits for fresh idle reports and cannot restart a daily measurement forever",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      const states = yield* watchedStates;
      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.updateReadiness(machineId, true);
      yield* nextMeasuring(commands);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);

      for (let n = 0; n < 2; n++) {
        yield* sessions.disconnect(machineId);
        const back = yield* connect();
        assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
        yield* measurements.updateReadiness(machineId, false);
        yield* sessions.refresh([machineId]);
        assert.equal((yield* Queue.take(back))._tag, "Refresh");
        yield* measurements.updateReadiness(machineId, true);
        yield* nextMeasuring(back);
        assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      }

      yield* sessions.disconnect(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Failed", null]);
      const back = yield* connect();
      yield* measurements.updateReadiness(machineId, true);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(back))._tag, "Refresh");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "an interrupted daily measurement stays cancellable while offline",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      yield* measurements.updateReadiness(machineId, true);
      yield* nextMeasuring(commands);
      yield* sessions.disconnect(machineId);

      const [offline] = yield* measurements
        .watch(machineId)
        .pipe(Stream.take(1), Stream.runCollect);

      assert.equal(offline?.measurement._tag, "Measuring");
      yield* measurements.stop(machineId);
      const back = yield* connect();
      yield* measurements.updateReadiness(machineId, true);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(back))._tag, "Refresh");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "cleanup returns only its own scan and leaves the full measurement on the Disk tab",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      yield* measurements.measure(machineId);
      yield* report(yield* nextMeasuring(commands), 40);

      const stopped = yield* measurements.measureCopies(machineId).pipe(Effect.forkScoped);
      const cancelled = yield* nextMeasuring(commands);
      yield* Fiber.interrupt(stopped);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");

      const pending = yield* measurements.measureCopies(machineId).pipe(Effect.forkScoped);
      const command = yield* Queue.take(commands);
      assert(command._tag === "MeasureDiskUse" && command.repositoriesOnly);
      assert.equal((yield* measurements.measureCopies(machineId))._tag, "Failed");
      yield* report(cancelled, 70);
      yield* report(command.requestId, 90);
      const { measuredAt, checkouts } = diskUse(90);
      assert.deepEqual(yield* Fiber.join(pending), {
        _tag: "Measured",
        machineId,
        measuredAt,
        checkouts,
        incomplete: false,
      });
      const [state] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(state?.latest?.groups[0]?.bytes, 40);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "Clean up allows an hour to scan and a minute to report before stopping the scan",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const sessions = yield* AgentSessions;
      yield* sessions
        .heartbeat(machineId)
        .pipe(Effect.repeat(Schedule.spaced("15 seconds")), Effect.forkScoped);

      const slow = yield* measurements.measureCopies(machineId).pipe(Effect.forkScoped);
      const request = yield* nextMeasuring(commands);
      yield* TestClock.adjust("1 hour");
      yield* report(request, 90);
      assert.equal((yield* Fiber.join(slow))._tag, "Measured");

      const stuck = yield* measurements.measureCopies(machineId).pipe(Effect.forkScoped);
      yield* nextMeasuring(commands);
      yield* TestClock.adjust("61 minutes");
      assert.equal((yield* Fiber.join(stuck))._tag, "Failed");
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "a cleanup scan preserves the retry count of a paused daily measurement",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      const commands = yield* connectPump;
      yield* measurements.updateReadiness(machineId, true);
      yield* nextMeasuring(commands);

      for (let i = 0; i < 2; i++) {
        yield* measurements.updateReadiness(machineId, false);
        assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
        const pending = yield* measurements.measureCopies(machineId).pipe(Effect.forkScoped);
        const request = yield* nextMeasuring(commands);

        if (i === 0) {
          yield* report(request, 90);
          yield* Fiber.join(pending);
        } else {
          yield* Fiber.interrupt(pending);
          assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
        }

        yield* measurements.updateReadiness(machineId, true);
        yield* sessions.refresh([machineId]);
        assert.equal((yield* Queue.take(commands))._tag, "MeasureDiskUse");
        assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      }

      yield* measurements.updateReadiness(machineId, false);
      const [state] = yield* measurements.watch(machineId).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(state?.measurement._tag, "Failed");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

const containersOn = (
  day: string,
  { freeGB, containersGB }: { readonly freeGB: number; readonly containersGB: number },
): DiskUse => ({
  measuredAt: DateTime.makeUnsafe(day),
  disk: {
    name: "/",
    holdsHome: true,
    totalBytes: 500e9,
    freeBytes: freeGB * 1e9,
    purgeableBytes: 0,
  },
  sharesBlocks: false,
  groups: [{ kind: "containers", bytes: containersGB * 1e9, incomplete: false, parts: [] }],
  checkouts: [],
});

const growthSince = (lowSince: DateTime.Utc) =>
  DiskUseMeasurements.use((measurements) =>
    measurements.growthSince(new Map([[machineId, lowSince]])),
  );

test(
  "compares a nearly full disk with the last scan before it filled, until it has space again",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;

      const growthAfter = Effect.fnUntraced(function* (use: DiskUse) {
        yield* measurements.measure(machineId);
        const requestId = yield* nextMeasuring(commands);
        yield* measurements.receive({
          machineId,
          requestId,
          result: { _tag: "Measured", use },
        });

        const growth = (yield* growthSince(use.measuredAt)).get(machineId);

        return growth ? [growth.bytes / 1e9, DateTime.formatIsoDateUtc(growth.since)] : null;
      });

      const full = { freeGB: 30, containersGB: 120 };

      assert.equal(
        yield* growthAfter(containersOn("2026-12-01", { freeGB: 200, containersGB: 10 })),
        null,
      );
      assert.equal(
        yield* growthAfter(containersOn("2026-12-02", { freeGB: 120, containersGB: 60 })),
        null,
      );
      assert.deepEqual(yield* growthAfter(containersOn("2026-12-03", full)), [60, "2026-12-02"]);
      assert.deepEqual(yield* growthAfter(containersOn("2026-12-04", full)), [60, "2026-12-02"]);
      assert.equal(
        yield* growthAfter(containersOn("2026-12-05", { freeGB: 130, containersGB: 20 })),
        null,
      );
      assert.deepEqual(yield* growthAfter(containersOn("2026-12-06", full)), [100, "2026-12-05"]);

      const filledAgain = DateTime.makeUnsafe("2026-12-07");
      assert.equal((yield* growthSince(filledAgain)).size, 0);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "a low disk is measured once for each alert, unless a scan is already recent",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;

      const lowSince = (time: string) =>
        measurements.measureSince(machineId, DateTime.makeUnsafe(time));

      const waiting = Queue.size(commands);

      yield* lowSince("2026-12-01T00:00:00Z");
      yield* lowSince("2026-12-01T00:00:00Z");
      const requestId = yield* nextMeasuring(commands);
      yield* measurements.receive({
        machineId,
        requestId,
        result: { _tag: "Failed", message: "Stopped" },
      });
      yield* lowSince("2026-12-01T00:00:00Z");
      assert.equal(yield* waiting, 0);

      yield* lowSince("2026-12-05T00:00:00Z");
      const use = containersOn("2026-12-05T00:03:00Z", { freeGB: 30, containersGB: 60 });
      yield* measurements.receive({
        machineId,
        requestId: yield* nextMeasuring(commands),
        result: { _tag: "Measured", use },
      });

      yield* lowSince("2026-12-05T00:10:00Z");
      assert.equal(yield* waiting, 0);
      yield* lowSince("2026-12-05T04:00:00Z");
      const stillFilling = containersOn("2026-12-05T04:03:00Z", { freeGB: 55, containersGB: 60 });
      yield* measurements.receive({
        machineId,
        requestId: yield* nextMeasuring(commands),
        result: { _tag: "Measured", use: stillFilling },
      });

      yield* lowSince("2026-12-05T04:10:00Z");
      yield* nextMeasuring(commands);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);

test(
  "repos and large folders stay unnamed once their machine stops showing repos",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const machines = yield* MachineStore;
      const commands = yield* connectPump;

      const allowRepositories = (repositories: boolean) =>
        machines.recordPermissions(machineId, {
          allowedTiers: [],
          policyReadable: true,
          permissions: { repositories },
        });

      const withFolder = (freeGB: number, folderGB: number): DiskUse => ({
        ...containersOn("2026-12-01", { freeGB, containersGB: 10 }),
        checkouts: diskUse(40).checkouts,
        largeItems: {
          items: [{ path: "/work-old", kind: "folder", bytes: folderGB * 1e9, incomplete: false }],
        },
      });

      for (const use of [withFolder(200, 10), withFolder(30, 180)]) {
        yield* measurements.measure(machineId);
        yield* measurements.receive({
          machineId,
          requestId: yield* nextMeasuring(commands),
          result: { _tag: "Measured", use },
        });
      }

      const namesFolder = Effect.gen(function* () {
        const use = yield* measurements.latest(machineId);

        return [
          use?.checkouts.length !== 0,
          use?.largeItems !== undefined,
          (yield* growthSince(at)).has(machineId),
        ];
      });

      assert.deepEqual(yield* namesFolder, [true, true, true]);
      yield* allowRepositories(false);
      assert.deepEqual(yield* namesFolder, [false, false, false]);
      assert.equal((yield* measurements.latest(machineId))?.groups[0]?.bytes, 10e9);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);
