import { Cause, Effect, Schema } from "effect";
import { SqlError } from "effect/sql";

export function redactStorageErrors<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return Effect.catchCauseIf(
    effect,
    (cause) =>
      cause.reasons.some(
        (reason) =>
          Cause.isDieReason(reason) &&
          (SqlError.isSqlError(reason.defect) || Schema.isSchemaError(reason.defect)),
      ),
    () => Effect.die(new Error("The hub couldn't access its data. Try again.")),
  );
}
