import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const saved = {
  ...defaultPreferences,
  fleet: {
    ...defaultPreferences.fleet,
    sort: { by: "status", descending: true },
    hiddenColumns: ["cost"],
    columnOrder: ["temperature", "status", "cpu"],
  },
} as const;

const upgrade = upgradedTestDatabase(
  "0186_fleetUptimeColumn",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into settings(id,open_preferences_json) values (1,${JSON.stringify(saved)})`;
  }),
);

test(
  "an upgrade keeps a saved Fleet view, shows Uptime and lets it be sorted by and hidden",
  testEffect(() =>
    Effect.gen(function* () {
      const { get, update } = yield* PreferencesStore;
      assert.deepEqual<unknown>(yield* get(null), saved);

      const fleet = {
        sort: { by: "uptime", descending: false },
        hiddenColumns: ["cost", "uptime"],
      } as const;

      yield* update(null, { fleet });
      assert.deepEqual<unknown>((yield* get(null)).fleet, { ...saved.fleet, ...fleet });
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
