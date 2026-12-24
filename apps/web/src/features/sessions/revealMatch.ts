import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";

function openAround(found: Element) {
  let closed = found.closest("details:not([open])");

  while (closed !== null) {
    closed.setAttribute("open", "");
    closed = closed.closest("details:not([open])");
  }
}

export const revealMatch = Mount.make(
  "RevealMatch",
  { args: { wanted: Schema.Boolean } },
  (body: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.filter(({ wanted }) => wanted),
      Stream.runForEach(() =>
        Effect.andThen(
          nextFrame,
          Effect.sync(() => {
            const found = body.querySelector("mark") ?? body;
            openAround(found);
            found.scrollIntoView({ block: "nearest" });
          }),
        ),
      ),
      Effect.as(Component.noop),
    ),
);
