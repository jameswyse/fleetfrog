import { Effect, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";

import { JsonColumn } from "../persistence/database.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const initialPolling = Schema.encodeSync(JsonColumn(PollingSettings))(defaultPollingSettings);

export interface StoredSettings<A, Change> {
  readonly settings: SubscriptionRef.SubscriptionRef<A>;
  readonly update: <R = never>(
    change: Change,
    recordChange?: (change: Change) => Effect.Effect<void, StorageError, R>,
  ) => Effect.Effect<void, StorageError, R>;
}

export const storedSettings = Effect.fnUntraced(function* <A, Change>(
  column: "polling_json" | "cleanup_json",
  codec: Schema.Codec<A, string>,
  initial: A,
  apply: (current: A, change: Change) => { next: A; applied: Change } | null,
) {
  const sql = yield* SqlClient.SqlClient;

  const decode = Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ value: Schema.NullOr(codec) })),
  );

  const encode = Schema.encodeEffect(codec);

  const read = sql`select ${sql(column)} as value from settings where id = 1 for update`.pipe(
    Effect.flatMap(decode),
    Effect.map(([row]) => row?.value ?? initial),
  );

  const settings = yield* SubscriptionRef.make(yield* read);

  const update = Effect.fn("StoredSettings.update")(
    <R = never>(
      change: Change,
      recordChange: (change: Change) => Effect.Effect<void, StorageError, R> = () => Effect.void,
    ) =>
      SubscriptionRef.updateEffect(settings, () =>
        Effect.gen(function* () {
          yield* sql`insert into settings (id, polling_json) values (1, ${initialPolling})
            on conflict (id) do nothing`;
          const current = yield* read;
          const result = apply(current, change);

          if (result === null) {
            return current;
          }

          const encoded = yield* encode(result.next);
          yield* sql`update settings set ${sql(column)} = ${encoded} where id = 1`;
          yield* recordChange(result.applied);

          return result.next;
        }).pipe(sql.withTransaction),
      ),
    Effect.uninterruptible,
  );

  return { settings, update };
});
