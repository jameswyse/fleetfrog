import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";

export const sharedElement = Mount.make(
  "SharedElement",
  { args: { name: Schema.String }, beforeCommit: true },
  (element: HTMLElement, { name }) =>
    Effect.sync(() => {
      element.style.setProperty("--shared-element", name);

      return Component.noop;
    }),
);
