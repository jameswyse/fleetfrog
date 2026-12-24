import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const oneDisk = MachineId.make(randomUUID());
const twoDisks = MachineId.make(randomUUID());
const unreported = MachineId.make(randomUUID());
const at = "1970-01-01T00:00:00.000Z";

const info = {
  hostname: "orchard",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/kit",
  agentVersion: "1.0.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
};

const root = { name: "/", holdsHome: true, totalBytes: 2000, freeBytes: 900, purgeableBytes: 100 };
const crates = { ...root, name: "crates", holdsHome: false };

const usageOf = (disks: ReadonlyArray<typeof root>) =>
  JSON.stringify({
    cpuUsedShare: 0.5,
    memoryUsedBytes: 300,
    loadAverage: [1.25, 0.5, 0.25],
    disks,
    sampledAt: at,
  });

const upgrade = upgradedTestDatabase(
  "0051_diskReadings",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const [id, stored] of [
      [oneDisk, usageOf([root])],
      [twoDisks, usageOf([root, crates])],
      [unreported, null],
    ] as const) {
      yield* sql`insert into machines ${sql.insert({
        id,
        token_hash: id,
        info_json: JSON.stringify(info),
        discovery_roots_json: "[]",
        paired_at: at,
        usage_json: stored,
      })}`;
      yield* sql`insert into machine_readings ${sql.insert([
        { machine_id: id, at, cpu: 0.5, memory: 0.25, disk: 0.375 },
        { machine_id: id, at: "1970-01-01T01:00:00.000Z", cpu: 0.5, memory: 0.25, disk: null },
      ])}`;
    }
  }),
);

test(
  "an upgrade keeps the history of a machine's only disk, and of every machine's CPU and memory",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      yield* TestClock.adjust({ hours: 2 });

      assert.deepEqual(yield* machines.diskReadings(oneDisk), [
        { name: "/", readings: [{ at: DateTime.makeUnsafe(at), usedBytes: 750 }] },
      ]);
      assert.deepEqual(yield* machines.diskReadings(twoDisks), []);
      assert.deepEqual(yield* machines.diskReadings(unreported), []);

      const { readings } = yield* machines.readings({ machineId: twoDisks, range: "day" });

      assert.deepEqual(
        readings.map(({ cpu, memory }) => [cpu, memory]),
        [
          [0.5, 0.25],
          [0.5, 0.25],
        ],
      );
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
