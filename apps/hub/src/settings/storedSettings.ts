import { Effect, Schedule, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

export interface StoredSettings<A, Change> {
  readonly settings: SubscriptionRef.SubscriptionRef<A>;
  readonly readForUpdate: Effect.Effect<A, StorageError>;
  readonly update: <R = never, E = never>(
    change: Change,
    recordChange?: (change: Change) => Effect.Effect<void, StorageError, R>,
    check?: (current: A) => Effect.Effect<void, E, R>,
  ) => Effect.Effect<void, StorageError | E, R>;
}

export const reloadSettings = <A>(
  settings: SubscriptionRef.SubscriptionRef<A>,
  read: Effect.Effect<A, StorageError>,
) =>
  SubscriptionRef.updateEffect(settings, () => read).pipe(
    Effect.tapError(logStorageFailure),
    Effect.retry({ schedule: Schedule.spaced("1 second"), while: isStorageError }),
    Effect.orDie,
  );

export const storedSettings = Effect.fnUntraced(function* <A, Change>(
  column:
    | "polling_json"
    | "cleanup_json"
    | "library_json"
    | "automation_json"
    | "tracing_receiver_hash"
    | "prices_json"
    | "runner_prices_json",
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

  const showSaved = reloadSettings(settings, read);

  const update = Effect.fn("StoredSettings.update")(
    function* <R = never, E = never>(
      change: Change,
      recordChange: (change: Change) => Effect.Effect<void, StorageError, R> = () => Effect.void,
      check?: (current: A) => Effect.Effect<void, E, R>,
    ) {
      yield* sql`insert into settings (id) values (1)
        on conflict (id) do nothing`;
      const current = yield* read;

      if (check) {
        yield* check(current);
      }

      const result = apply(current, change);
      yield* sql.afterCommit(showSaved);

      if (result === null) {
        return;
      }

      const encoded = yield* encode(result.next);
      yield* sql`update settings set ${sql(column)} = ${encoded} where id = 1`;
      yield* recordChange(result.applied);
    },
    sql.withTransaction,
    Effect.uninterruptible,
  );

  return { settings, readForUpdate: read, update };
});
