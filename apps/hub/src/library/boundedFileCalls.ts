import { Config, Effect, Predicate, Schema, Semaphore } from "effect";

import type { Duration } from "effect";

export class FileCallStalled extends Schema.TaggedError<
  FileCallStalled,
  { readonly brand: unique symbol }
>()("FileCallStalled", {}) {}

export class FileMissing extends Schema.TaggedError<
  FileMissing,
  { readonly brand: unique symbol }
>()("FileMissing", {}) {}

export class FileCallFailed extends Schema.TaggedError<
  FileCallFailed,
  { readonly brand: unique symbol }
>()("FileCallFailed", { code: Schema.NullOr(Schema.String) }) {}

const missingCodes = new Set(["ENOENT", "ENOTDIR"]);

function failure(cause: unknown) {
  const code =
    Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code) ? cause.code : null;

  return code !== null && missingCodes.has(code) ? new FileMissing() : new FileCallFailed({ code });
}

const defaultPatience = "20 seconds";
const giveUp = Effect.fail(new FileCallStalled());

export const boundedFileCalls = Effect.gen(function* () {
  const runSync = Effect.runSyncWith(yield* Effect.context());
  const threads = yield* Config.Int("UV_THREADPOOL_SIZE").pipe(Config.withDefault(4));
  const permits = Semaphore.makeUnsafe(Math.max(1, Math.floor(threads / 2)));
  const stalled = new Set<object>();

  const finish = (run: () => Promise<void>) =>
    Effect.tryPromise({ try: run, catch: failure }).pipe(
      Semaphore.withPermits(permits, 1),
      Effect.ignore,
      Effect.forkDetach,
      Effect.asVoid,
    );

  const attempt = <A>(
    run: () => Promise<A>,
    {
      patience = defaultPatience,
      discard,
    }: {
      readonly patience?: Duration.Input;
      readonly discard?: (late: A) => Promise<void>;
    } = {},
  ) => {
    const turn = Semaphore.take(permits, 1).pipe(
      Effect.timeoutOrElse({ duration: patience, orElse: () => giveUp }),
    );

    const start = (restore: <B, E, R>(effect: Effect.Effect<B, E, R>) => Effect.Effect<B, E, R>) =>
      Effect.suspend(() => {
        const call = run().finally(() => {
          stalled.delete(call);
          runSync(Semaphore.release(permits, 1));
        });

        return Effect.tryPromise({ try: () => call, catch: failure }).pipe(
          Effect.timeoutOrElse({
            duration: patience,
            orElse: () => Effect.sync(() => stalled.add(call)).pipe(Effect.andThen(giveUp)),
          }),
          restore,
          Effect.onError(() =>
            discard
              ? Effect.tryPromise({ try: () => call.then(discard), catch: failure }).pipe(
                  Effect.ignore,
                  Effect.forkDetach,
                  Effect.asVoid,
                )
              : Effect.void,
          ),
        );
      });

    return Effect.suspend(() =>
      stalled.size > 0
        ? giveUp
        : Effect.uninterruptibleMask((restore) =>
            restore(turn).pipe(Effect.andThen(start(restore))),
          ),
    );
  };

  return { attempt, finish };
});

export type FileCallError = FileCallStalled | FileCallFailed | FileMissing;
