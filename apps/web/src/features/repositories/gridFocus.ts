import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const keepGridFocusVisible = Mount.make("KeepGridFocusVisible", {}, (table: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const grid = table.closest<HTMLElement>("[data-preview-grid]");
      let width = grid?.clientWidth ?? 0;

      const observer = new ResizeObserver(() => {
        if (!grid) {
          return;
        }

        const left = grid.scrollLeft;

        if (grid.clientWidth < width && left && Math.abs(left) + width >= grid.scrollWidth - 1) {
          grid.scrollLeft = Math.sign(left) * grid.scrollWidth;
        }

        width = grid.clientWidth;
      });

      if (grid) {
        observer.observe(grid);
      }

      table.addEventListener("focusin", ({ target }) => {
        if (target instanceof HTMLElement && target.matches(":focus-visible")) {
          if (target.matches('[data-cell$=":0"]')) {
            grid?.scrollTo({ left: 0 });
          }

          target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      });

      return observer;
    }),
    (observer) => Effect.sync(() => observer.disconnect()),
  ).pipe(Effect.as(Component.noop)),
);
