import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const revealSearch = Mount.make("RevealSearch", {}, (box: HTMLElement) =>
  Effect.sync(() => {
    const field = box.querySelector("input");

    field?.addEventListener("focus", () => field.scrollIntoView({ block: "nearest" }));

    return Component.noop;
  }),
);
