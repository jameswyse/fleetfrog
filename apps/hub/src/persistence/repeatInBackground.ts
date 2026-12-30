import { Cause, Effect, Schedule } from "effect";

import { diagnostic } from "../hubTracing.ts";
import { logStorageFailure, type StorageError } from "./storageFailure.ts";

const pauseAfterDefect = "30 seconds";

export function describeDefect(defect: unknown) {
  return defect instanceof Error
    ? {
        error: defect.name,
        at: defect.stack
          ?.replace(defect.message, "")
          .match(/^ {4}at .*$/m)?.[0]
          .trim(),
      }
    : { error: "Unknown" };
}

export function supervise<R>(
  work: Effect.Effect<void, StorageError, R>,
  task: string,
): Effect.Effect<void, never, R> {
  return work.pipe(
    Effect.catch(logStorageFailure),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Effect.logError(`${task} failed unexpectedly. Trying again soon.`).pipe(
          Effect.annotateLogs(describeDefect(Cause.squash(cause))),
          Effect.andThen(Effect.sleep(pauseAfterDefect)),
          Effect.andThen(Effect.suspend(() => supervise(work, task))),
        ),
    ),
  );
}

export function outliveFailures<R>(work: Effect.Effect<void, StorageError, R>, task: string) {
  return supervise(work.pipe(Effect.withSpan(task, diagnostic("job"))), task);
}

export function repeatInBackground<R>(work: Effect.Effect<void, StorageError, R>, task: string) {
  return outliveFailures(work, task).pipe(
    Effect.repeat(Schedule.spaced("2 seconds")),
    Effect.forkScoped,
  );
}
