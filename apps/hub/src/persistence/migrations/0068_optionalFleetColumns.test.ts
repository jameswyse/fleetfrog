import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const saved = {
  ...defaultPreferences,
  fleet: {
    ...defaultPreferences.fleet,
    sort: { by: "cpu", descending: true },
    compact: true,
    hiddenColumns: ["cost"],
  },
} as const;

const upgraded = {
  ...saved,
  fleet: { ...saved.fleet, hiddenColumns: ["cost", "network", "temperature", "status"] },
};

const chooser = UserId.make(randomUUID());
const newcomer = UserId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0068_optionalFleetColumns",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* Effect.forEach(
      [chooser, newcomer],
      (id) =>
        sql`insert into users ${sql.insert({
          id,
          email: `${id}@example.test`,
          display_name: "Kit",
          role: "admin",
          created_at: "2026-09-01T10:00:00.000Z",
          preferences_json: id === chooser ? JSON.stringify(saved) : null,
        })}`,
    );
    yield* sql`insert into settings(id,open_preferences_json) values (1,${JSON.stringify(saved)})`;
  }),
);

test(
  "an upgrade keeps a saved Fleet view and leaves the new columns off",
  testEffect(() =>
    Effect.gen(function* () {
      const { get } = yield* PreferencesStore;

      assert.deepEqual<unknown>(yield* get(chooser), upgraded);
      assert.deepEqual<unknown>(yield* get(null), upgraded);
      assert.deepEqual(yield* get(newcomer), defaultPreferences);
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
