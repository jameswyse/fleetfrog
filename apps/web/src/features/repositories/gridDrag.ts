import { Effect, Stream } from "effect";
import { Mount } from "effect/ui";
import { Sortable } from "effect/ui/kit";

import { draggedClass, trackGroupDrag } from "../groups/groupDrag.ts";

const stuckBy = "--stuck-by";

function measureStuckHeading(grid: HTMLElement, id: string) {
  const heading = grid
    .querySelector(`[${Sortable.item}="${CSS.escape(id)}"]`)
    ?.closest<HTMLElement>("th[scope=rowgroup]");

  if (!heading) {
    return;
  }

  const shownAt = heading.getBoundingClientRect().top;
  heading.style.position = "static";
  const distance = shownAt - heading.getBoundingClientRect().top;
  heading.style.removeProperty("position");
  heading.style.setProperty(stuckBy, `${distance}px`);
}

export const TrackGridDrag = Mount.makeStream("TrackGridDrag", {}, (grid: HTMLElement) =>
  trackGroupDrag(grid, { disabled: false, holdsPage: false }).pipe(
    Stream.tap((event) =>
      Effect.sync(() => {
        if (event._tag === "Started") {
          measureStuckHeading(grid, event.id);
        }
      }),
    ),
  ),
);

export const draggedHeadingClass = `${draggedClass} translate-y-[calc(var(--sortable-drag-y)+var(--stuck-by,0px))]!`;
