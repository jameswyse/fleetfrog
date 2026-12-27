import { Effect, Schema } from "effect";
import { Command, Component, Mount, Renderer } from "effect/ui";

import { linkScroller } from "../../markdown/followLinks.ts";
import { previewFrame } from "./fillScreen.ts";
import { visiblePlaces } from "./holdPlace.ts";
import { firstVisibleLine, textRevision } from "./holdTextPlace.ts";

export const ReadingPosition = Schema.Struct({ progress: Schema.Finite, excerpt: Schema.String });

export const readPosition = Command.make("Library/readingPosition", { args: {} }, () =>
  Effect.sync(() => {
    const pane =
      "document" in globalThis && document.querySelector(`[${previewFrame}] [${linkScroller}]`);

    if (!pane || pane.scrollTop <= 0) {
      return { progress: 0, excerpt: "" };
    }

    const text = pane.querySelector<HTMLElement>(`[${textRevision}]`);

    const excerpt = text
      ? firstVisibleLine(text, pane.getBoundingClientRect().top, pane.clientHeight)
      : (visiblePlaces(pane, pane).find(
          ({ element, top }) =>
            top >= pane.scrollTop - pane.clientHeight / 2 &&
            top < pane.scrollTop + pane.clientHeight &&
            element.textContent.trim().length > 0,
        )?.element.textContent ?? "");

    return {
      progress: pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight),
      excerpt: excerpt.trim().slice(0, 120),
    };
  }),
);

export const restoreReading = Mount.make(
  "Library/restoreReading",
  { args: { progress: Schema.Finite } },
  (frame: HTMLElement, { progress }) =>
    Effect.gen(function* () {
      let pending = progress > 0;

      const restore = () => {
        if (!pending) {
          return;
        }

        const pane = frame.matches(`[${linkScroller}]`)
          ? frame
          : frame.querySelector(`[${linkScroller}]`);

        if (pane && pane.clientHeight && pane.scrollHeight > pane.clientHeight) {
          pane.scrollTop = progress * (pane.scrollHeight - pane.clientHeight);
          pending = false;
        }
      };

      restore();

      if (pending) {
        yield* Renderer.onFlush({ after: restore });
      }

      return Component.noop;
    }),
);
