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
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const owner = UserId.make(randomUUID());
const at = "2026-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0198_machineLibraryFolders",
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
  }),
);

test(
  "a machine paired before the upgrade shows no folders until its agent allows them",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* MachineStore;
      const shown = store.find(machineId).pipe(Effect.map((found) => found.libraryFolders));
      const reported = { allowedTiers: [], policyReadable: true, libraryFolders: ["/work/plans"] };

      assert.equal(yield* shown, null);

      yield* store.recordPermissions(machineId, reported);
      assert.equal(yield* shown, null);

      yield* store.recordPermissions(machineId, {
        ...reported,
        permissions: { "library-folders": true },
      });
      assert.deepEqual(yield* shown, ["/work/plans"]);

      yield* store.recordPermissions(machineId, {
        ...reported,
        permissions: { "library-folders": false },
      });
      assert.equal(yield* shown, null);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
