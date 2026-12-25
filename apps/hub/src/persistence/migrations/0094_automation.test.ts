import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { AutomationStore } from "../../settings/automationStore.ts";
import { JsonColumn } from "../database.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machine = MachineId.make(randomUUID());
const pairedAt = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

const upgrade = upgradedTestDatabase(
  "0094_automation",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [spec] = demoMachines;
    assert(spec);

    yield* sql`insert into settings(id) values (1)`;
    yield* sql`insert into machines ${sql.insert({
      id: machine,
      token_hash: "fixture",
      info_json: yield* Schema.encodeEffect(JsonColumn(MachineInfo))(
        machineInfo(spec, pairedAt, "1.2.0"),
      ),
      discovery_roots_json: "[]",
      paired_at: DateTime.formatIso(pairedAt),
      has_repositories: true,
      has_sessions: true,
    })}`;
  }),
);

test(
  "an upgraded installation does nothing by itself until somebody turns it on",
  liveEffect(() =>
    Effect.gen(function* () {
      const { settings } = yield* AutomationStore;
      const { find } = yield* MachineStore;

      assert.deepEqual(yield* SubscriptionRef.get(settings), {
        updateAgents: false,
        emptyTrashDays: null,
      });
      assert.equal((yield* find(machine)).update, null);
    }).pipe(
      Effect.provide(
        Layer.merge(AutomationStore.layer, MachineStore.layer).pipe(Layer.provide(upgrade)),
      ),
    ),
  ),
);
