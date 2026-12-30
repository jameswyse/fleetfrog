import { randomUUID } from "node:crypto";

import { Effect, Layer, Struct } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences, type Preferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedFleetView, upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const darkOnly = UserId.make(randomUUID());
const chooser = UserId.make(randomUUID());
const beforeUsage = UserId.make(randomUUID());
const newcomer = UserId.make(randomUUID());

const dark = { ...defaultPreferences, colorScheme: "dark", fleet: upgradedFleetView } as const;
const unchosen = { ...dark, usage: { columns: [] } };
const chosen = { ...dark, usage: { columns: ["reasoning"] } } as const;

const stored = (saved: Partial<Preferences>) =>
  JSON.stringify({
    ...Struct.omit(saved, ["sessions"]),
    fleet: { ...saved.fleet, hiddenColumns: [] },
  });

const users = [
  { id: darkOnly, saved: unchosen },
  { id: chooser, saved: chosen },
  { id: beforeUsage, saved: Struct.omit(dark, ["usage"]) },
  { id: newcomer, saved: null },
].map(({ id, saved }) => ({
  id,
  email: `${id}@example.test`,
  display_name: "Owner",
  role: "admin",
  created_at: "2026-01-01T00:00:00.000Z",
  preferences_json: saved && stored(saved),
}));

const upgrade = upgradedTestDatabase(
  "0038_unchosenUsageColumns",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.forEach(users, (user) => sql`insert into users ${sql.insert(user)}`);
    yield* sql`insert into settings (id, open_preferences_json) values (1, ${stored(unchosen)})`;
  }),
);

test(
  "an upgrade forgets an empty list of Usage columns and keeps a chosen one",
  testEffect(() =>
    Effect.gen(function* () {
      const { get, update } = yield* PreferencesStore;

      assert.deepEqual<unknown>(yield* get(darkOnly), { ...dark, usage: {} });
      assert.deepEqual<unknown>(yield* get(null), { ...dark, usage: {} });
      assert.deepEqual<unknown>(yield* get(chooser), {
        ...chosen,
        usage: { columns: ["reasoning", "cacheHitRate"] },
      });
      assert.deepEqual<unknown>(yield* get(beforeUsage), { ...dark, usage: {} });
      assert.deepEqual(yield* get(newcomer), defaultPreferences);

      yield* update(darkOnly, { usage: { columns: [] } });
      yield* update(darkOnly, { blurPersonal: true });
      assert.deepEqual((yield* get(darkOnly)).usage, { columns: [] });
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
