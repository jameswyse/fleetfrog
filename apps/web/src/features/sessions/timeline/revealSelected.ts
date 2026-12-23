import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

export const revealSelected = Mount.make(
  "RevealSelected",
  { args: { selected: Schema.NullOr(Schema.String) } },
  (steps: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(() =>
        Effect.sync(() =>
          steps.querySelector("button[aria-current]")?.scrollIntoView({ block: "nearest" }),
        ),
      ),
      Effect.as(Component.noop),
    ),
);
