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
  "0167_agentPermissions",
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
  "an older machine has no last reported permissions until it connects",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      assert.equal((yield* store.find(machineId)).lastPermissions, null);
      yield* store.recordPermissions(machineId, {
        allowedTiers: ["containers", "management"],
        policyReadable: true,
      });
      assert.deepEqual((yield* store.find(machineId)).lastPermissions, [
        "containers",
        "management",
      ]);
      yield* store.recordPermissions(machineId, { allowedTiers: [], policyReadable: true });
      assert.deepEqual((yield* store.find(machineId)).lastPermissions, []);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
