import { Effect } from "effect";
import { Mount, Component } from "effect/ui";

export const nearEnd = Mount.make("Library/nearEnd", {}, (element: HTMLElement) =>
  Effect.callback<void>((resume) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          resume(Effect.void);
        }
      },
      { rootMargin: "700px" },
    );

    observer.observe(element);

    return Effect.sync(() => observer.disconnect());
  }),
);

export const actionButtons = Mount.make("Library/actionButtons", {}, (element: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      element.addEventListener(
        "click",
        (event) => {
          const button =
            event.target instanceof Element && event.target.closest("[data-entry-actions]");

          if (!button || button.closest("[data-entry-list]") !== element) {
            return;
          }

          const { left, bottom } = button.getBoundingClientRect();
          button.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: left,
              clientY: bottom,
              button: 2,
            }),
          );
        },
        { signal: controller.signal },
      );

      return controller;
    }),
    (controller) => Effect.sync(() => controller.abort()),
  ).pipe(Effect.as(Component.noop)),
);
