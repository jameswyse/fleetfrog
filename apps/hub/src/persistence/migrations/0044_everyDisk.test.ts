import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const measured = MachineId.make(randomUUID());
const unmeasured = MachineId.make(randomUUID());
const unreported = MachineId.make(randomUUID());
const at = "2026-12-01T00:00:00.000Z";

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

const readings = { cpuUsedShare: 0.5, memoryUsedBytes: 300, loadAverage: [1.25, 0.5, 0.25] };
const disk = { totalBytes: 1994972499968, freeBytes: 50, purgeableBytes: 10 };

const upgrade = upgradedTestDatabase(
  "0044_everyDisk",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const [id, stored] of [
      [measured, JSON.stringify({ ...readings, disk, sampledAt: at })],
      [unmeasured, JSON.stringify({ ...readings, disk: null, sampledAt: at })],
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
  "an upgrade keeps the disk each machine last reported and shows all of a machine's disks",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const usage = { ...readings, sampledAt: DateTime.makeUnsafe(at) };

      assert.deepEqual<unknown>((yield* machines.find(measured)).usage, {
        ...usage,
        disks: [{ name: "Disk", holdsHome: true, ...disk }],
      });
      assert.deepEqual<unknown>((yield* machines.find(unmeasured)).usage, { ...usage, disks: [] });
      assert.equal((yield* machines.find(unreported)).usage, null);
      assert.deepEqual((yield* machines.find(measured)).diskFigure, { _tag: "AllDisks" });
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
