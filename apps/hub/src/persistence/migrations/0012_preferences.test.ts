import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import {
  upgradedFleetView,
  upgradedProjectsView,
  upgradedTestDatabase,
} from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const stored = JSON.stringify({
  colorScheme: "dark",
  blurPersonal: true,
  slowProjectUpdates: true,
});

const upgrade = upgradedTestDatabase(
  "0012_preferences",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at,preferences_json)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z',${stored})`;
    yield* sql`insert into settings(id,polling_json,open_preferences_json)
      values (1,'{}',${stored})`;
  }),
);

const store = PreferencesStore.layer.pipe(Layer.provideMerge(upgrade));

test(
  "removes the retired slow project updates preference from stored preferences",
  liveEffect(() =>
    Effect.gen(function* () {
      const preferences = yield* PreferencesStore;

      const expected = {
        ...defaultPreferences,
        colorScheme: "dark",
        blurPersonal: true,
        fleet: upgradedFleetView,
        projects: upgradedProjectsView,
      } as const;

      assert.deepEqual(yield* preferences.get(owner), expected);
      assert.deepEqual(yield* preferences.get(null), expected);

      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select 1 from settings where open_preferences_json like '%"slowProjectUpdates"%'
          union all
          select 1 from users where preferences_json like '%"slowProjectUpdates"%'`,
        [],
      );
    }).pipe(Effect.provide(store)),
  ),
);
