import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, describe, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { PreferencesStore } from "./preferencesStore.ts";

const ada = UserId.make("0b8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");

const WithUser = PreferencesStore.layer.pipe(
  Layer.provideMerge(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        yield* sql`insert into settings ${sql.insert({
          id: 1,
          polling_json: JSON.stringify({
            idleStatusSeconds: 300,
            watchingStatusSeconds: 30,
            discoverySeconds: 1800,
            githubSeconds: 900,
          }),
        })}`;
        yield* sql`insert into users ${sql.insert({
          id: ada,
          email: "ada@example.com",
          display_name: "Ada",
          role: "admin",
          password_hash: "unused",
          created_at: "2026-09-01T00:00:00.000Z",
        })}`;
      }),
    ).pipe(Layer.provideMerge(TestDatabase)),
  ),
);

const Fresh = PreferencesStore.layer.pipe(Layer.provide(TestDatabase));

describe("preferencesStore", () => {
  test(
    "gives existing users and the open dashboard the defaults, then keeps each apart",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;
        const dark = { colorScheme: "dark", blurPersonal: true } as const;
        const light = { colorScheme: "light" } as const;

        assert.deepEqual(yield* preferences.get(ada), defaultPreferences);
        assert.deepEqual(yield* preferences.get(null), defaultPreferences);

        yield* preferences.update(ada, dark);
        yield* preferences.update(null, light);

        assert.deepEqual(yield* preferences.get(ada), { ...defaultPreferences, ...dark });
        assert.deepEqual(yield* preferences.get(null), { ...defaultPreferences, ...light });
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "two computers saving different preferences at once keep both changes",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;

        for (const viewer of [ada, null]) {
          const [, second] = yield* overlapWrites(
            preferences.update(viewer, { colorScheme: "dark" }),
            preferences.update(viewer, { blurPersonal: true }),
          );

          const both = { ...defaultPreferences, colorScheme: "dark", blurPersonal: true };
          assert.deepEqual<unknown>(second, both);
          assert.deepEqual<unknown>(yield* preferences.get(viewer), both);
        }
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "two tabs changing row height and nesting in Sessions keep both edits",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;

        for (const viewer of [ada, null]) {
          yield* overlapWrites(
            preferences.update(viewer, { sessions: { compact: false } }),
            preferences.update(viewer, { sessions: { nested: false } }),
          );

          const saved = yield* preferences.get(viewer);
          assert.equal(saved.sessions.compact, false);
          assert.equal(saved.sessions.nested, false);
        }
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "preferences saved before 1.3 still read, and a Usage option saved elsewhere keeps the rest",
    testEffect(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const preferences = yield* PreferencesStore;
        const { machine: _, ...earlier } = defaultPreferences;
        const saved = JSON.stringify({ ...earlier, usage: { columns: ["output"] } });
        yield* sql`update users set preferences_json = ${saved} where id = ${ada}`;

        assert.deepEqual(yield* preferences.get(ada), {
          ...defaultPreferences,
          usage: { columns: ["output"] },
        });

        yield* overlapWrites(
          preferences.update(ada, { usage: { range: "week" } }),
          preferences.update(ada, { usage: { columns: [] }, machine: { range: "day" } }),
        );
        yield* preferences.update(ada, { machine: { metric: "memory" } });

        assert.deepEqual(yield* preferences.get(ada), {
          ...defaultPreferences,
          usage: { range: "week", columns: [] },
          machine: { range: "day", metric: "memory" },
        });
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "column orders load from before they existed and with columns that no longer do, and a Usage option saved elsewhere keeps the order",
    testEffect(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const preferences = yield* PreferencesStore;
        const { fleet, projects } = defaultPreferences;
        const { columnOrder: _, ...earlierFleet } = fleet;

        const saved = JSON.stringify({
          ...defaultPreferences,
          fleet: { ...earlierFleet, compact: true },
          projects: { ...projects, columnOrder: ["retired", "cost", "cost", "repositories"] },
          usage: { columnOrder: ["output", "retired"] },
        });

        yield* sql`update users set preferences_json = ${saved} where id = ${ada}`;
        yield* preferences.update(ada, { usage: { columns: ["input", "output"] } });

        assert.deepEqual(yield* preferences.get(ada), {
          ...defaultPreferences,
          fleet: { ...fleet, compact: true, columnOrder: [] },
          projects: { ...projects, columnOrder: ["cost", "repositories"] },
          usage: { columns: ["input", "output"], columnOrder: ["output"] },
        });
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "choosing cost or tokens keeps a saved Usage order, unless it orders by either",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;
        const output = { by: "output", descending: true } as const;
        const cheapest = { by: "cost", descending: false } as const;

        yield* preferences.update(ada, { usage: { sort: output } });
        const kept = yield* preferences.update(ada, { usage: { measure: "tokens" } });
        assert.deepEqual(kept.usage, { sort: output, measure: "tokens" });

        yield* preferences.update(ada, { usage: { sort: cheapest } });
        const cleared = yield* preferences.update(ada, { usage: { measure: "cost" } });
        assert.deepEqual(cleared.usage, { sort: null, measure: "cost" });
      }).pipe(Effect.provide(WithUser)),
    ),
  );

  test(
    "saves the open dashboard's preferences on a hub that hasn't saved settings",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;

        const saved = yield* preferences.update(null, { colorScheme: "dark" });

        assert.deepEqual(saved, { ...defaultPreferences, colorScheme: "dark" });
        assert.deepEqual(yield* preferences.get(null), saved);
      }).pipe(Effect.provide(Fresh)),
    ),
  );
});
