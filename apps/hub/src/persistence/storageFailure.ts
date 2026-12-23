import { Cause, Effect, Predicate, Schema, Stream } from "effect";
import { HttpServerResponse } from "effect/http";
import { SqlError } from "effect/sql";

import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

export type StorageError = SqlError.SqlError | Schema.SchemaError;

export const isStorageError = (error: unknown): error is StorageError =>
  SqlError.isSqlError(error) || Schema.isSchemaError(error);

const unavailableCodes = new Set(["25006", "53300", "55000", "57P01", "57P02", "57P03"]);

export function isDatabaseUnavailable({ reason }: SqlError.SqlError) {
  const { cause } = reason;

  return (
    reason._tag === "ConnectionError" ||
    (Predicate.hasProperty(cause, "code") &&
      Predicate.isString(cause.code) &&
      unavailableCodes.has(cause.code))
  );
}

export const logStorageFailure = (error: StorageError) =>
  Effect.logError("The hub couldn't access its data.").pipe(
    Effect.annotateLogs({
      error: error._tag,
      reason: error._tag === "SqlError" ? error.reason._tag : error.issue._tag,
    }),
  );

export function redactTransactionDefects<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.catchCauseIf(
      (cause) =>
        cause.reasons.some((reason) => Cause.isDieReason(reason) && isStorageError(reason.defect)),
      (cause) =>
        Effect.gen(function* () {
          const redacted: Array<Cause.Reason<E>> = [];

          for (const reason of cause.reasons) {
            if (Cause.isDieReason(reason) && isStorageError(reason.defect)) {
              yield* logStorageFailure(reason.defect);
              redacted.push(
                Cause.makeDieReason(new Error("The hub couldn't complete a database transaction.")),
              );
            } else {
              redacted.push(reason);
            }
          }

          return yield* Effect.failCause(Cause.fromReasons(redacted));
        }),
    ),
  );
}

const unavailable = (error: StorageError) =>
  logStorageFailure(error).pipe(Effect.andThen(Effect.fail(new StorageUnavailable())));

export function rpcStorage<A, E, R>(effect: Effect.Effect<A, E | StorageError, R>) {
  return effect.pipe(redactTransactionDefects, Effect.catchIf(isStorageError, unavailable));
}

export function streamStorage<A, E, R>(stream: Stream.Stream<A, E | StorageError, R>) {
  return stream.pipe(
    Stream.catchIf(isStorageError, (error) => Stream.fromEffect(unavailable(error))),
  );
}

export function httpStorage<A, E, R>(effect: Effect.Effect<A, E | StorageError, R>) {
  return effect.pipe(
    redactTransactionDefects,
    Effect.catchIf(isStorageError, (error) =>
      logStorageFailure(error).pipe(
        Effect.as(
          HttpServerResponse.text("The hub couldn't access its data. Try again.", { status: 503 }),
        ),
      ),
    ),
  );
}
