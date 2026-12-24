import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const reported = MachineId.make(randomUUID());
const unreported = MachineId.make(randomUUID());
const at = "2026-12-01T00:00:00.000Z";

const info = {
  hostname: "studio",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/kit",
  agentVersion: "0.11.4",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
};

const usage = {
  disk: { totalBytes: 1994972499968, freeBytes: 50, purgeableBytes: 10 },
  memoryUsedBytes: 300,
  loadAverage: [1.25, 0.5, 0.25],
  sampledAt: at,
};

const upgrade = upgradedTestDatabase(
  "0017_machineReadings",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const [id, stored] of [
      [reported, JSON.stringify(usage)],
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
    }
  }),
);

test(
  "an upgrade keeps each machine's last usage and removes its new readings with the machine",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const machines = yield* MachineStore;
      const { disk, ...readings } = usage;

      const kept = {
        ...readings,
        disks: [{ name: "Disk", holdsHome: true, ...disk }],
        cpuUsedShare: null,
        sampledAt: DateTime.makeUnsafe(at),
      };

      assert.deepEqual<unknown>((yield* machines.find(reported)).usage, kept);
      assert.equal((yield* machines.find(unreported)).usage, null);

      yield* machines.recordUsage({
        machineId: reported,
        usage: { ...kept, loadAverage: [0, 0, 0] },
      });
      assert.equal((yield* sql`select 1 from machine_readings`).length, 1);
      yield* machines.remove(reported);
      assert.equal((yield* sql`select 1 from machine_readings`).length, 0);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
