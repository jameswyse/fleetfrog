import { Cause, Effect, Schedule } from "effect";

import { logStorageFailure, type StorageError } from "./storageFailure.ts";

const pauseAfterDefect = "30 seconds";

function describeDefect(defect: unknown) {
  return defect instanceof Error
    ? { error: defect.name, at: defect.stack?.match(/^ {4}at .*$/m)?.[0].trim() }
    : { error: "Unknown" };
}

export function outliveFailures<R>(work: Effect.Effect<void, StorageError, R>, task: string) {
  return work.pipe(
    Effect.catch(logStorageFailure),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Effect.logError(`${task} failed unexpectedly. Trying again soon.`).pipe(
          Effect.annotateLogs(describeDefect(Cause.squash(cause))),
          Effect.andThen(Effect.sleep(pauseAfterDefect)),
        ),
    ),
  );
}

export function repeatInBackground<R>(work: Effect.Effect<void, StorageError, R>, task: string) {
  return outliveFailures(work, task).pipe(
    Effect.repeat(Schedule.spaced("2 seconds")),
    Effect.forkScoped,
  );
}
