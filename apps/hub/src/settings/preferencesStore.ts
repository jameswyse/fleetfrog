import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { defaultPreferences, Preferences } from "@fleetfrog/protocol/domain/preferences";

import { JsonColumn } from "../persistence/database.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const PreferencesJson = JsonColumn(Preferences);
const encodePreferences = Schema.encodeSync(PreferencesJson);
const encodePolling = Schema.encodeSync(JsonColumn(PollingSettings));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ preferences: Schema.NullOr(PreferencesJson) })),
);

export class PreferencesStore extends Context.Service<
  PreferencesStore,
  {
    readonly get: (userId: UserId | null) => Effect.Effect<Preferences, StorageError>;
    readonly set: (
      userId: UserId | null,
      preferences: Preferences,
    ) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/PreferencesStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      return {
        get: Effect.fn("PreferencesStore.get")((userId) =>
          (userId === null
            ? sql`select open_preferences_json as preferences from settings where id = 1`
            : sql`select preferences_json as preferences from users where id = ${userId}`
          ).pipe(
            Effect.flatMap(decodeRows),
            Effect.map(([row]) => row?.preferences ?? defaultPreferences),
          ),
        ),
        set: Effect.fn("PreferencesStore.set")(
          (userId, preferences) =>
            userId === null
              ? sql`insert into settings ${sql.insert({
                  id: 1,
                  polling_json: encodePolling(defaultPollingSettings),
                  open_preferences_json: encodePreferences(preferences),
                })} on conflict (id) do update set open_preferences_json = excluded.open_preferences_json`
              : sql`update users set preferences_json = ${encodePreferences(preferences)} where id = ${userId}`,
          Effect.asVoid,
        ),
      };
    }),
  );
}
