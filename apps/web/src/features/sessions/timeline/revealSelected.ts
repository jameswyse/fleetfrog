import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const revealSelected = Mount.make("RevealSelected", {}, (step: HTMLElement) =>
  Effect.sync(() => {
    step.scrollIntoView({ block: "nearest" });

    return Component.noop;
  }),
);
