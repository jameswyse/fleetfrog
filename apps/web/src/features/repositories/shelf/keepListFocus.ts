import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const listSelector = "[data-entry-list]";

export const keepListFocus = Mount.make("Shelf/keepListFocus", {}, (page: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      let focused: Element | null = null;

      page.addEventListener(
        "focusin",
        ({ target }) => {
          focused = target instanceof Element && target.closest(listSelector) ? target : null;
        },
        { signal: listening.signal },
      );

      const observer = new MutationObserver(() => {
        if (focused === null || focused.isConnected) {
          return;
        }

        focused = null;

        if (document.activeElement === document.body) {
          (
            page.querySelector<HTMLElement>(listSelector) ?? page.querySelector<HTMLElement>("h1")
          )?.focus({ preventScroll: true });
        }
      });

      observer.observe(page, { childList: true, subtree: true });

      return () => {
        observer.disconnect();
        listening.abort();
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);
