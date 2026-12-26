import { Effect, Layer, Stream } from "effect";

import { holdsPage } from "#/ui/isEditing.ts";

export const holdChangedForms = Layer.effectDiscard(
  Stream.fromEventListener<Event>(document, "change", { capture: true }).pipe(
    Stream.runForEach(({ target }) =>
      Effect.sync(() => {
        if (target instanceof Element) {
          target.closest("form")?.setAttribute(holdsPage, "");
        }
      }),
    ),
    Effect.forkScoped,
  ),
);
