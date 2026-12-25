import { Effect } from "effect";
import { Component, Mount, Renderer } from "effect/ui";

import { changedMark } from "../../markdown/followedViews.ts";
import { linkScroller } from "../../markdown/followLinks.ts";

export const holdTextPlace = Mount.make("HoldTextPlace", {}, (text: HTMLElement) =>
  Effect.gen(function* () {
    const scroller = text.closest(`[${linkScroller}]`);
    const markIn = () => text.querySelector(`[${changedMark}]`);
    const revisionOf = (mark: Element | null) => mark?.getAttribute(changedMark) ?? null;
    let before = { revision: revisionOf(markIn()), height: 0, scrolled: 0 };

    if (scroller !== null) {
      yield* Renderer.onFlush({
        before: () => {
          before = {
            revision: revisionOf(markIn()),
            height: text.offsetHeight,
            scrolled: scroller.scrollTop,
          };
        },
        after: () => {
          const mark = markIn();

          if (mark === null || revisionOf(mark) === before.revision) {
            return;
          }

          const grown = text.offsetHeight - before.height;
          const edge = scroller.getBoundingClientRect().top;
          const bottom = mark.getBoundingClientRect().bottom + scroller.scrollTop - before.scrolled;

          if (bottom - grown <= edge) {
            scroller.scrollTop = before.scrolled + grown;
          }
        },
      });
    }

    return Component.noop;
  }),
);
