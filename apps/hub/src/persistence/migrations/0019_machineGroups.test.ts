import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const stored = JSON.stringify({ colorScheme: "dark", blurPersonal: true });

const upgrade = upgradedTestDatabase(
  "0019_machineGroups",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users (id, email, display_name, role, created_at, preferences_json)
      values (${owner}, 'owner@example.test', 'Owner', 'admin', '2026-01-01T00:00:00.000Z', ${stored})`;
    yield* sql`insert into settings (id, open_preferences_json) values (1, ${stored})`;
  }),
);

test(
  "an upgrade keeps saved preferences and starts Fleet in its default view",
  testEffect(() =>
    Effect.gen(function* () {
      const preferences = yield* PreferencesStore;
      const expected = { colorScheme: "dark", blurPersonal: true, fleet: defaultFleetView };

      assert.deepEqual<unknown>(yield* preferences.get(owner), expected);
      assert.deepEqual<unknown>(yield* preferences.get(null), expected);
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
