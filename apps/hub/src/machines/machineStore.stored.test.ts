import { Effect, Struct } from "effect";
import { assert, test } from "ubqtest";

import { MachineCollection } from "@fleetfrog/protocol/dashboard/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { LimitsColumn } from "../limits/machineLimits.ts";
import { JsonColumn } from "../persistence/database.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { jsonColumns, sampledColumns, storedCopy } from "../persistence/testStoredColumns.ts";
import stored from "./machineStore.stored.json" with { type: "json" };
import { MachineRow } from "./machineStore.ts";

import type { Schema } from "effect";

const columns = {
  ...Struct.pick(MachineRow.fields, [
    "info_json",
    "allowed_tiers_json",
    "custom_icon_json",
    "discovery_roots_json",
    "root_statuses_json",
    "usage_json",
    "disk_figure_json",
    "trash_json",
    "links_json",
    "coding_agents_json",
    "agent_update_json",
  ]),
  session_counts_json: JsonColumn(MachineCollection.fields.counts),
  limits_json: LimitsColumn,
} satisfies Record<keyof typeof stored, Schema.Top>;

test("what earlier versions stored about a machine still decodes", () => {
  assert.match(storedCopy(stored, columns), stored);
});

test(
  "the stored samples include every JSON column of the machines table",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* jsonColumns("machines"), sampledColumns(stored));
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
