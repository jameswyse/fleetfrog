import { Effect, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { JsonColumn } from "../persistence/database.ts";
import { reloadSettings } from "../settings/storedSettings.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

export interface ConnectionStore<Connection> {
  readonly readForUpdate: Effect.Effect<Connection | null, StorageError>;
  readonly connection: SubscriptionRef.SubscriptionRef<Connection | null>;
  readonly save: <E, R>(
    change: (previous: Connection | null) => Connection | null,
    recordChange: (previous: Connection | null) => Effect.Effect<void, E, R>,
  ) => Effect.Effect<void, E | StorageError, R>;
}

export type ConnectionColumn =
  | "github_json"
  | "boat_json"
  | "exe_dev_json"
  | "fly_json"
  | "tailscale_json";

export const makeConnectionStore = <Connection extends object>(
  column: ConnectionColumn,
  schema: Schema.Codec<Connection, unknown>,
) => {
  const StoredJson = JsonColumn(schema);
  const encodeStored = Schema.encodeSync(StoredJson);

  const decodeRows = Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ stored: Schema.NullOr(StoredJson) })),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const read = sql`select ${sql(column)} as stored from settings where id=1 for update`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(([row]) => row?.stored ?? null),
    );

    const connection = yield* SubscriptionRef.make(yield* read);

    const save = Effect.fn("ConnectionStore.save")(
      <E, R>(
        change: (previous: Connection | null) => Connection | null,
        recordChange: (previous: Connection | null) => Effect.Effect<void, E, R>,
      ) =>
        Effect.gen(function* () {
          yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
          const previous = yield* read;
          const next = change(previous);
          const encoded = next === null ? null : encodeStored(next);
          yield* sql`update settings set ${sql(column)}=${encoded} where id=1`;
          yield* recordChange(previous);

          yield* sql.afterCommit(reloadSettings(connection, read));
        }).pipe(sql.withTransaction),
      Effect.uninterruptible,
    );

    return { readForUpdate: read, connection, save };
  });
};
