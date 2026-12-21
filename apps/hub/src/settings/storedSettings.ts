import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import type { StorageError } from "../persistence/storageFailure.ts";

export interface StoredSettings<A> {
  readonly settings: SubscriptionRef.SubscriptionRef<A>;
  readonly update: <R = never>(
    next: A,
    recordChange?: Effect.Effect<void, StorageError, R>,
  ) => Effect.Effect<void, StorageError, R>;
}

export const storedSettings = Effect.fnUntraced(function* <A>(
  initial: A,
  save: (next: A) => Effect.Effect<unknown, StorageError>,
) {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* SubscriptionRef.make(initial);

  const update = Effect.fn("StoredSettings.update")(
    <R = never>(next: A, recordChange: Effect.Effect<void, StorageError, R> = Effect.void) =>
      SubscriptionRef.updateEffect(settings, () =>
        save(next).pipe(Effect.andThen(recordChange), sql.withTransaction, Effect.as(next)),
      ),
    Effect.uninterruptible,
  );

  return { settings, update };
});
