import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const at = "1970-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0149_gpuReadings",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [fixture] = demoMachines;
    assert(fixture);

    const info = yield* Schema.encodeEffect(Schema.toCodecJson(MachineInfo))(
      machineInfo(fixture, DateTime.makeUnsafe(at), "1.0.0"),
    );

    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machineId},'hash',${JSON.stringify(info)},'[]',${at})`;
    yield* sql`insert into machine_readings(machine_id, at, cpu, memory, disks_json) values (${machineId}, ${at}, 0.25, 0.5, '{}')`;
  }),
);

test(
  "history from before the upgrade has no GPU reading",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const history = yield* machines.readings({ machineId, range: "hour" });
      assert.deepEqual(history.readings, [
        {
          at: DateTime.makeUnsafe(at),
          cpu: 0.25,
          memory: 0.5,
          gpu: null,
          network: null,
          cpuCelsius: null,
        },
      ]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
