import { Effect, Predicate, Schedule } from "effect";
import { SqlError } from "effect/sql";

import { logStorageFailure, type StorageError } from "./storageFailure.ts";

const unavailable = new Set(["53300", "55000", "57P01", "57P02", "57P03"]);

function canRetry(error: StorageError) {
  if (!SqlError.isSqlError(error)) {
    return false;
  }

  const { cause } = error.reason;

  return (
    error.isRetryable ||
    (Predicate.hasProperty(cause, "code") &&
      Predicate.isString(cause.code) &&
      unavailable.has(cause.code))
  );
}

export function watchDatabase<A, R>(watch: Effect.Effect<A, StorageError, R>) {
  return watch.pipe(
    Effect.tapError((error) =>
      logStorageFailure(error).pipe(Effect.annotateLogs({ retrying: canRetry(error) })),
    ),
    Effect.retry({
      while: canRetry,
      schedule: Schedule.spaced("1 second"),
    }),
    Effect.tapError(() =>
      Effect.logError("The hub stopped refreshing data. Check PostgreSQL and restart the hub."),
    ),

    Effect.forkScoped,
  );
}
