import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const { fleet, sessions } = defaultPreferences;

const saved = {
  ...defaultPreferences,
  fleet: { ...fleet, hiddenColumns: ["cost"] },
  sessions: { ...sessions, hiddenColumns: ["started"] },
};

const sorted = {
  ...defaultPreferences,
  fleet: { ...fleet, sort: { by: "status", descending: false }, hiddenColumns: [] },
};

const alreadyHidden = {
  ...defaultPreferences,
  fleet: { ...fleet, hiddenColumns: ["status"] },
  sessions: { ...sessions, hiddenColumns: ["agent"] },
};

const [chooser, sorter, hider, newcomer] = [
  UserId.make(randomUUID()),
  UserId.make(randomUUID()),
  UserId.make(randomUUID()),
  UserId.make(randomUUID()),
];

const upgrade = upgradedTestDatabase(
  "0070_marksBesideNames",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* Effect.forEach(
      [
        { id: chooser, preferences: saved },
        { id: sorter, preferences: sorted },
        { id: hider, preferences: alreadyHidden },
        { id: newcomer, preferences: null },
      ],
      ({ id, preferences }) =>
        sql`insert into users ${sql.insert({
          id,
          email: `${id}@example.test`,
          display_name: "Kit",
          role: "admin",
          created_at: "2026-09-01T10:00:00.000Z",
          preferences_json: preferences && JSON.stringify(preferences),
        })}`,
    );
    yield* sql`insert into settings(id,open_preferences_json) values (1,${JSON.stringify(saved)})`;
  }),
);

test(
  "an upgrade turns off the columns a mark beside the name replaces, unless the view sorts by them",
  testEffect(() =>
    Effect.gen(function* () {
      const { get } = yield* PreferencesStore;

      const upgraded = {
        ...saved,
        fleet: { ...saved.fleet, hiddenColumns: ["cost", "status"] },
        sessions: { ...saved.sessions, hiddenColumns: ["started", "agent"] },
      };

      assert.deepEqual<unknown>(yield* get(chooser), upgraded);
      assert.deepEqual<unknown>(yield* get(null), upgraded);
      assert.deepEqual<unknown>(yield* get(sorter), sorted);
      assert.deepEqual<unknown>(yield* get(hider), alreadyHidden);
      assert.deepEqual(yield* get(newcomer), defaultPreferences);
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
