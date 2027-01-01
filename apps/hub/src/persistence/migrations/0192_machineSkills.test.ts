import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { readMachineSkills } from "../../skills/machineSkills.ts";
import { wantedOn } from "../../skills/skillStorage.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const owner = UserId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0192_machineSkills",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [fixture] = demoMachines;
    assert(fixture);

    const info = yield* Schema.encodeEffect(Schema.toCodecJson(MachineInfo))(
      machineInfo(fixture, DateTime.makeUnsafe(at), "1.0.0"),
    );

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin',${at})`;
    yield* sql`insert into machines(id,owner,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machineId},${owner},'hash',${JSON.stringify(info)},'[]',${at})`;
    yield* sql`insert into skill_versions(owner,number,checksum,items_json,changed_json)
      values (${owner},1,${"a".repeat(64)},'[]','[]')`;
  }),
);

test(
  "a machine paired before the upgrade wants the published skills and has reported nothing",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const allows = store.find(machineId).pipe(Effect.map((found) => found.allowsSkills));

      assert.equal(yield* allows, null);
      assert.deepEqual(yield* wantedOn(machineId), { version: 1, checksum: "a".repeat(64) });
      assert.deepEqual(yield* readMachineSkills(owner), { machines: [machineId], reports: [] });

      yield* store.recordPermissions(machineId, {
        allowedTiers: [],
        policyReadable: true,
        permissions: { skills: true },
      });
      assert.equal(yield* allows, true);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
