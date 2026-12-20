import { Effect, Predicate, Schedule } from "effect";
import { SqlError } from "effect/sql";

const unavailable = new Set(["53300", "55000", "57P01", "57P02", "57P03"]);

function canRetry(error: unknown) {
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

export function watchDatabase<A, R>(watch: Effect.Effect<A, never, R>) {
  return watch.pipe(
    Effect.catchDefect(Effect.fail),
    Effect.retry({
      while: (error) =>
        canRetry(error)
          ? Effect.logWarning("The hub couldn't refresh its data. Retrying.").pipe(Effect.as(true))
          : Effect.succeed(false),
      schedule: Schedule.spaced("1 second"),
    }),
    Effect.tapError((error) =>
      SqlError.isSqlError(error)
        ? Effect.logError(
            "The hub stopped refreshing data. Check PostgreSQL and restart the hub.",
          ).pipe(Effect.annotateLogs({ reason: error.reason._tag }))
        : Effect.void,
    ),
    Effect.orDie,
    Effect.forkScoped,
  );
}
