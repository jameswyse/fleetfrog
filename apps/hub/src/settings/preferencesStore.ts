import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  changePreferences,
  defaultPreferences,
  Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { JsonColumn } from "../persistence/database.ts";

import type { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const PreferencesJson = JsonColumn(Preferences);
const encodePreferences = Schema.encodeSync(PreferencesJson);

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ preferences: Schema.NullOr(PreferencesJson) })),
);

export class PreferencesStore extends Context.Service<
  PreferencesStore,
  {
    readonly get: (userId: UserId | null) => Effect.Effect<Preferences, StorageError>;
    readonly update: (
      userId: UserId | null,
      patch: PreferencesPatch,
    ) => Effect.Effect<Preferences, StorageError>;
  }
>()("fleetfrog/PreferencesStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = (userId: UserId | null, lock = sql``) =>
        (userId === null
          ? sql`select open_preferences_json as preferences from settings where id = 1 ${lock}`
          : sql`select preferences_json as preferences from users where id = ${userId} ${lock}`
        ).pipe(
          Effect.flatMap(decodeRows),
          Effect.map(([row]) => row?.preferences ?? defaultPreferences),
        );

      return {
        get: Effect.fn("PreferencesStore.get")((userId) => read(userId)),
        update: Effect.fn("PreferencesStore.update")(function* (userId, patch) {
          if (userId === null) {
            yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
          }

          const next = changePreferences(yield* read(userId, sql`for update`), patch);
          const encoded = encodePreferences(next);

          yield* userId === null
            ? sql`update settings set open_preferences_json = ${encoded} where id = 1`
            : sql`update users set preferences_json = ${encoded} where id = ${userId}`;

          return next;
        }, sql.withTransaction),
      };
    }),
  );
}
