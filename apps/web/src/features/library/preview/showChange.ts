import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import { openAround } from "#/ui/openAround.ts";

import { changedMark } from "../../markdown/followedViews.ts";
import { previewFrame } from "./fillScreen.ts";

export const showChange = Mount.make("ShowChange", {}, (button: HTMLElement) =>
  Effect.gen(function* () {
    const show = () => {
      const change = button
        .closest(`[${previewFrame}]`)
        ?.querySelector<HTMLElement>(`[${changedMark}]`);

      if (change) {
        openAround(change);
        change.scrollIntoView({ block: "center" });

        for (const highlight of change.getAnimations()) {
          highlight.currentTime = 0;
          highlight.play();
        }
      }
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = new AbortController();
        button.addEventListener("click", show, { signal: listeners.signal });

        return listeners;
      }),
      (listeners) => Effect.sync(() => listeners.abort()),
    );

    return Component.noop;
  }),
);
