import { Effect } from "effect";
import { Component, Mount, Renderer } from "effect/ui";

import { linkScroller } from "../../markdown/followLinks.ts";

const deepest = 8;

interface Place {
  readonly element: Element;
  readonly top: number;
}

export function visiblePlaces(root: Element, scroller: Element): ReadonlyArray<Place> {
  const edge = scroller.getBoundingClientRect().top;
  const position = scroller.scrollTop - edge;

  const placesUnder = (parent: Element, depth: number): ReadonlyArray<Place> => {
    for (const element of parent.children) {
      const { top, bottom, height } = element.getBoundingClientRect();

      if (height > 0 && bottom > edge) {
        const next = element.nextElementSibling;
        const inside = depth < deepest ? placesUnder(element, depth + 1) : [];

        return [
          ...inside,
          { element, top: top + position },
          ...(next === null
            ? []
            : [{ element: next, top: next.getBoundingClientRect().top + position }]),
        ];
      }
    }

    return [];
  };

  return placesUnder(root, 0);
}

export const holdPlace = Mount.make("HoldPlace", {}, (content: HTMLElement) =>
  Effect.gen(function* () {
    const scroller = content.closest(`[${linkScroller}]`);
    let places: ReadonlyArray<Place> = [];
    let scrolled = 0;

    if (scroller !== null) {
      yield* Renderer.onFlush({
        before: () => {
          scrolled = scroller.scrollTop;
          places = scrolled > 0 ? visiblePlaces(content, scroller) : [];
        },
        after: () => {
          const kept = places.find(({ element }) => content.contains(element));

          if (kept !== undefined) {
            const { top } = kept.element.getBoundingClientRect();
            const moved = top + scroller.scrollTop - scroller.getBoundingClientRect().top;
            const shift = moved - kept.top;

            if (Math.abs(shift) >= 0.5) {
              scroller.scrollTop = scrolled + shift;
            }
          }

          places = [];
        },
      });
    }

    return Component.noop;
  }),
);
