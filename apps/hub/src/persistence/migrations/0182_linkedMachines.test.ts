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

const machineIds = [MachineId.make(randomUUID()), MachineId.make(randomUUID())] as const;
const at = "2026-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0182_linkedMachines",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [fixture] = demoMachines;
    assert(fixture);

    const info = yield* Schema.encodeEffect(Schema.toCodecJson(MachineInfo))(
      machineInfo(fixture, DateTime.makeUnsafe(at), "1.0.0"),
    );

    for (const id of machineIds) {
      yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
        values (${id},${id},${JSON.stringify(info)},'[]',${at})`;
    }
  }),
);

test(
  "machines paired before the upgrade aren't linked until both report the same group",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const [first, second] = machineIds;
      const linked = store.linkedTo(first).pipe(Effect.map((found) => found.map(({ id }) => id)));
      const report = { allowedTiers: [], policyReadable: true, linkGroup: "group" };

      assert.deepEqual(yield* linked, []);
      yield* store.recordPermissions(first, report);
      assert.deepEqual(yield* linked, []);
      yield* store.recordPermissions(second, { ...report, policyReadable: false });
      assert.deepEqual(yield* linked, [second]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
