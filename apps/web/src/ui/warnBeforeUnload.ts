import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const warnBeforeUnload = Mount.make("WarnBeforeUnload", {}, (field: HTMLElement) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const warn = (event: BeforeUnloadEvent) => {
        if ("unsaved" in field.dataset) {
          event.preventDefault();
        }
      };

      window.addEventListener("beforeunload", warn);

      return warn;
    }),
    () => Effect.never,
    (warn) => Effect.sync(() => window.removeEventListener("beforeunload", warn)),
  ).pipe(Effect.as(Component.noop)),
);
