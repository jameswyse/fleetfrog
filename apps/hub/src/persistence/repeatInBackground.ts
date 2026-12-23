import { Cause, Effect, Schedule } from "effect";

import { isStorageError, logStorageFailure, type StorageError } from "./storageFailure.ts";

export function repeatInBackground<R>(work: Effect.Effect<void, StorageError, R>, task: string) {
  return work.pipe(
    Effect.catch(logStorageFailure),
    Effect.catchCauseIf(
      (cause) =>
        cause.reasons.every((reason) => Cause.isDieReason(reason) && isStorageError(reason.defect)),
      () => Effect.logError(`${task} failed during a database transaction.`),
    ),
    Effect.repeat(Schedule.spaced("2 seconds")),
    Effect.forkScoped,
  );
}
