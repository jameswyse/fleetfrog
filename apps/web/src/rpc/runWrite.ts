import { Effect, Exit, Fiber, type Scope } from "effect";

export const runWrite = Effect.fnUntraced(function* <A, E>(
  scope: Scope.Scope,
  operation: Effect.Effect<A, E>,
) {
  const writing = yield* operation.pipe(Effect.forkIn(scope, { startImmediately: true }));

  return yield* Fiber.join(writing).pipe(
    Effect.onInterrupt(() =>
      Fiber.await(writing).pipe(
        Effect.flatMap((exit) =>
          Exit.isSuccess(exit)
            ? Effect.logInfo("The hub confirmed a write after the page closed.")
            : Effect.logWarning("A write failed or went unconfirmed after the page closed."),
        ),
        Effect.forkIn(scope),
      ),
    ),
  );
});
