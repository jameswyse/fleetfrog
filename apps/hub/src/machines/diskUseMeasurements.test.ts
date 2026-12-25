import { DateTime, Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { SqlClient } from "effect/sql";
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

const connectPump = Effect.gen(function* () {
  const sessions = yield* AgentSessions;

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

  const commands = yield* sessions.connect({
    machineId,
    capabilities: {
      allowedTiers: [],
      policyReadable: true,
      updatesItself: false,
      measuresDiskUse: true,
    },
  });

  return yield* commands.pipe(
    Stream.filter((command) => command._tag !== "Configure"),
    Stream.toQueue({ capacity: "unbounded" }),
  );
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

const layer = DiskUseMeasurements.layer.pipe(Layer.provideMerge(TestAgentSessions));

test(
  "keeps the last measurement while a new one runs, and ignores one that was stopped",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const commands = yield* connectPump;
      const states = yield* watchedStates;

      const report = (requestId: string, bytes: number) =>
        measurements.receive({
          machineId,
          requestId,
          result: { _tag: "Measured", use: diskUse(bytes) },
        });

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

      const report = (requestId: string, bytes: number) =>
        measurements.receive({
          machineId,
          requestId,
          result: { _tag: "Measured", use: diskUse(bytes) },
        });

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
  "stops waiting for a machine that disconnects while it measures",
  testEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;
      yield* connectPump;
      const states = yield* watchedStates;

      assert.deepEqual(yield* Queue.take(states), ["Idle", null]);
      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Measuring", null]);
      yield* sessions.disconnect(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Failed", null]);

      yield* measurements.measure(machineId);
      assert.deepEqual(yield* Queue.take(states), ["Failed", null]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);
