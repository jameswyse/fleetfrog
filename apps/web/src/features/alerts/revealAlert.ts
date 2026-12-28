import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";

export const revealAlert = Mount.make("RevealAlert", {}, (mark: HTMLElement) =>
  Effect.map(nextFrame, () => {
    mark.closest("li")?.scrollIntoView({ block: "center" });

    return Component.noop;
  }),
);
