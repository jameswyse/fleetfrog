import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const id = MachineId.make(randomUUID());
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

const usage = {
  cpuUsedShare: 0.5,
  memoryUsedBytes: 300,
  loadAverage: [1.25, 0.5, 0.25] as const,
  disks: [{ name: "/", holdsHome: true, totalBytes: 2000, freeBytes: 900, purgeableBytes: 100 }],
  sampledAt: DateTime.makeUnsafe(at),
};

const upgrade = upgradedTestDatabase(
  "0066_networkAndTemperature",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines ${sql.insert({
      id,
      token_hash: id,
      info_json: JSON.stringify(info),
      discovery_roots_json: "[]",
      paired_at: at,
      usage_json: JSON.stringify({ ...usage, sampledAt: at }),
    })}`;
    yield* sql`insert into machine_readings ${sql.insert({ machine_id: id, at, cpu: 0.5, memory: 0.25, disks_json: '{"/":1000}' })}`;
  }),
);

test(
  "an upgrade keeps the last usage and the history of a machine that never reported its network",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      yield* TestClock.adjust({ hours: 2 });

      assert.deepEqual((yield* machines.find(id)).usage, usage);
      assert.deepEqual((yield* machines.readings({ machineId: id, range: "week" })).readings, [
        {
          at: DateTime.makeUnsafe(at),
          cpu: 0.5,
          memory: 0.25,
          gpu: null,
          network: null,
          cpuCelsius: null,
        },
      ]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
