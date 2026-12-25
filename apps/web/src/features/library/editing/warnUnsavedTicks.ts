import { Effect, Layer } from "effect";

import { TaskTicks } from "./TaskTicks.ts";

export const warnUnsavedTicks = Layer.effectDiscard(
  Effect.gen(function* () {
    const { unsaved } = yield* TaskTicks;
    const run = Effect.runSyncWith(yield* Effect.context());

    const warn = (event: BeforeUnloadEvent) => {
      if (run(unsaved)) {
        event.preventDefault();
      }
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => window.addEventListener("beforeunload", warn)),
      () => Effect.sync(() => window.removeEventListener("beforeunload", warn)),
    );
  }),
);
