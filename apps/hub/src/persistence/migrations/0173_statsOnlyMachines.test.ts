import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const id = MachineId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";

const info = {
  hostname: "orchard",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/kit",
  agentVersion: "1.6.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
} as const;

const usage = {
  cpuUsedShare: 0.5,
  memoryUsedBytes: 300,
  loadAverage: [1.25, 0.5, 0.25] as const,
  disks: [{ name: "/", holdsHome: true, totalBytes: 2000, freeBytes: 900, purgeableBytes: 100 }],
};

const upgrade = upgradedTestDatabase(
  "0173_statsOnlyMachines",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines ${sql.insert({
      id,
      token_hash: id,
      info_json: JSON.stringify(info),
      discovery_roots_json: "[]",
      paired_at: at,
      usage_json: JSON.stringify({ ...usage, sampledAt: at }),
      has_repositories: true,
      has_sessions: true,
    })}`;
  }),
);

test(
  "an upgrade keeps a machine's features and load average, and its agent still supports everything",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machine = yield* machines.find(id);

      assert.deepEqual(machine.features, { repositories: true, sessions: true });
      assert.deepEqual(machine.usage, { ...usage, sampledAt: DateTime.makeUnsafe(at) });
      assert.equal(supports(machine, "repositories"), true);

      yield* machines.recordConnection({ machineId: id, info });
      assert.deepEqual((yield* machines.find(id)).features, { repositories: true, sessions: true });
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
