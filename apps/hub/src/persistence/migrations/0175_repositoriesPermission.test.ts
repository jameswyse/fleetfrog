import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0175_repositoriesPermission",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [fixture] = demoMachines;
    assert(fixture);

    const info = yield* Schema.encodeEffect(Schema.toCodecJson(MachineInfo))(
      machineInfo(fixture, DateTime.makeUnsafe(at), "1.0.0"),
    );

    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machineId},'hash',${JSON.stringify(info)},'[]',${at})`;
  }),
);

test(
  "a machine paired before the upgrade keeps Repositories until its agent turns it off",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const readable = { allowedTiers: [], policyReadable: true };

      const shown = store.find(machineId).pipe(
        Effect.map(({ allowsRepositories, features }) => ({
          allowsRepositories,
          repositories: features.repositories,
        })),
      );

      const on = { allowsRepositories: true, repositories: true };
      const off = { allowsRepositories: false, repositories: false };

      assert.deepEqual(yield* shown, on);
      assert.deepEqual(yield* store.recordPermissions(machineId, readable), {
        repositoriesChanged: false,
      });
      assert.deepEqual(yield* shown, on);

      assert.deepEqual(
        yield* store.recordPermissions(machineId, {
          ...readable,
          permissions: { repositories: false },
        }),
        { repositoriesChanged: true },
      );
      assert.deepEqual(yield* shown, off);

      yield* store.recordPermissions(machineId, { allowedTiers: [], policyReadable: false });
      assert.deepEqual(yield* shown, off);

      yield* store.recordPermissions(machineId, {
        ...readable,
        permissions: { repositories: true },
      });
      assert.deepEqual(yield* shown, on);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);

test(
  "a machine that stops sharing sessions no longer lists its coding agents",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const programs = [{ _tag: "Installed", tool: "codex", version: "0.180.0" }] as const;
      const listed = store.find(machineId).pipe(Effect.map((machine) => machine.codingAgents));
      const denied = { allowedTiers: [], policyReadable: true };

      yield* store.recordCodingAgents({ machineId, programs });
      yield* store.recordPermissions(machineId, denied);
      assert.deepEqual(yield* listed, programs);

      yield* store.recordPermissions(machineId, { ...denied, permissions: { repositories: true } });
      assert.deepEqual(yield* listed, []);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
