import { Cause, Effect, Exit, Fiber, MutableRef, Result, type Scope } from "effect";

import { LateFailureListener, type WriteProblem } from "./lateFailures.ts";

export type WriteOptions =
  | { readonly whenLate?: "report"; readonly task?: string }
  | { readonly whenLate: "ignore" };

export const runWrite = Effect.fnUntraced(function* <A, E>(
  scope: Scope.Scope,
  operation: Effect.Effect<A, E>,
  describe: (error: E) => WriteProblem,
  options: WriteOptions = {},
) {
  const listener = MutableRef.get(yield* LateFailureListener);
  const page = listener?.page();
  const writing = yield* operation.pipe(Effect.forkIn(scope, { startImmediately: true }));

  const reportLate = Effect.fnUntraced(function* (cause: Cause.Cause<E>) {
    yield* Effect.logWarning("A write failed or went unconfirmed after the page closed.");

    if (
      listener === null ||
      page === undefined ||
      options.whenLate === "ignore" ||
      Cause.hasInterruptsOnly(cause)
    ) {
      return;
    }

    const error = Cause.findError(cause);

    yield* listener.report({
      task: options.task ?? null,
      page,
      problem: Result.isSuccess(error) ? describe(error.success) : { _tag: "Unconfirmed" },
    });
  });

  return yield* Fiber.join(writing).pipe(
    Effect.onInterrupt(() =>
      Fiber.await(writing).pipe(
        Effect.flatMap((exit) =>
          Exit.isSuccess(exit)
            ? Effect.logInfo("The hub confirmed a write after the page closed.")
            : reportLate(exit.cause),
        ),
        Effect.forkIn(scope),
      ),
    ),
  );
});
