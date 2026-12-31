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
  "0178_t3Projects",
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
  "a machine paired before the upgrade has no answer about T3 Code until its agent gives one",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const readable = { allowedTiers: [], policyReadable: true };
      const allows = store.find(machineId).pipe(Effect.map((found) => found.allowsT3Projects));

      const report = (permissions?: { readonly "t3-projects"?: boolean }) =>
        store.recordPermissions(machineId, { ...readable, ...(permissions && { permissions }) });

      assert.equal(yield* allows, null);

      yield* report({ "t3-projects": true });
      assert.equal(yield* allows, true);

      yield* store.recordPermissions(machineId, { allowedTiers: [], policyReadable: false });
      assert.equal(yield* allows, true);

      yield* report({ "t3-projects": false });
      assert.equal(yield* allows, false);

      yield* report();
      assert.equal(yield* allows, null);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
