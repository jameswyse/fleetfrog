import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, describe, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { TestDatabase } from "../testDatabase.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const ada = UserId.make("0b8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");

const Migrated = PreferencesStore.layer.pipe(
  Layer.provide(
    upgradedTestDatabase(
      "0014",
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
    ),
  ),
);

const Fresh = PreferencesStore.layer.pipe(Layer.provide(TestDatabase));

describe("0014_preferences", () => {
  test(
    "gives existing users and the open dashboard the defaults, then keeps each apart",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;
        const defaults = { colorScheme: "system" as const, blurPersonal: false };

        assert.deepEqual(yield* preferences.get(ada), defaults);
        assert.deepEqual(yield* preferences.get(null), defaults);

        yield* preferences.set(ada, { colorScheme: "dark", blurPersonal: true });
        yield* preferences.set(null, { colorScheme: "light", blurPersonal: false });

        assert.deepEqual(yield* preferences.get(ada), {
          colorScheme: "dark",
          blurPersonal: true,
        });
        assert.deepEqual(yield* preferences.get(null), {
          colorScheme: "light",
          blurPersonal: false,
        });
      }).pipe(Effect.provide(Migrated)),
    ),
  );

  test(
    "saves the open dashboard's preferences on a hub that hasn't saved settings",
    testEffect(() =>
      Effect.gen(function* () {
        const preferences = yield* PreferencesStore;

        yield* preferences.set(null, { colorScheme: "dark", blurPersonal: true });

        assert.deepEqual(yield* preferences.get(null), {
          colorScheme: "dark",
          blurPersonal: true,
        });
      }).pipe(Effect.provide(Fresh)),
    ),
  );
});
