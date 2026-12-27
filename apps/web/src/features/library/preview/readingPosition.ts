import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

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
      ? firstVisibleLine(text, pane.getBoundingClientRect().top)
      : (visiblePlaces(pane, pane).find(({ element }) => element.textContent.trim().length > 0)
          ?.element.textContent ?? "");

    return {
      progress: pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight),
      excerpt: excerpt.trim().slice(0, 120),
    };
  }),
);
