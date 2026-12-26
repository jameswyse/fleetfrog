import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

export const watchShelf = Mount.make("WatchShelf", {}, (shelf: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const rail = shelf.querySelector<HTMLElement>("[data-rail]");
      const items = rail?.firstElementChild;
      const listeners = new AbortController();
      const { signal } = listeners;

      if (!rail || !items) {
        return () => undefined;
      }

      const measure = () => {
        const start = Math.abs(rail.scrollLeft);
        shelf.toggleAttribute("data-before", start > 1);
        shelf.toggleAttribute("data-after", start + rail.clientWidth < rail.scrollWidth - 1);
      };

      const revealFocused = () => {
        const item = [...items.children].find((child) => child.contains(document.activeElement));
        const place = item?.getBoundingClientRect();
        const shown = rail.getBoundingClientRect();

        if (
          place !== undefined &&
          place.width <= shown.width &&
          (place.left < shown.left || place.right > shown.right)
        ) {
          item?.scrollIntoView({ block: "nearest", inline: "center" });
        }
      };

      const observer = new ResizeObserver(() => {
        measure();
        revealFocused();
      });

      observer.observe(rail);
      observer.observe(items);
      rail.addEventListener("scroll", measure, { passive: true, signal });
      items.addEventListener("focusin", () => requestAnimationFrame(revealFocused), { signal });

      shelf.addEventListener(
        "click",
        ({ target }) => {
          const arrow =
            target instanceof Element ? target.closest<HTMLElement>("[data-slide]") : null;

          if (arrow !== null) {
            const towards = arrow.dataset.slide === "after" ? 1 : -1;
            const reading = getComputedStyle(rail).direction === "rtl" ? -1 : 1;
            const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

            rail.scrollBy({
              left: towards * reading * rail.clientWidth * 0.7,
              behavior: still ? "auto" : "smooth",
            });
          }
        },
        { signal },
      );

      return () => {
        observer.disconnect();
        listeners.abort();
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);
