import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const openedRows = new WeakMap<NavigationHistoryEntry, string>();

export const localWorkFocus = Mount.make("LocalWorkFocus", {}, (list: HTMLUListElement) =>
  Effect.gen(function* () {
    const entry = "navigation" in globalThis ? navigation.currentEntry : null;

    if (!entry) {
      return Component.noop;
    }

    const signal = yield* Effect.abortSignal;
    let selected: string | undefined;

    document.addEventListener(
      "click",
      (event) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null;

        selected =
          link &&
          !link.target &&
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
            ? link.querySelector<HTMLElement>("[data-work-row]")?.dataset.workRow
            : undefined;
      },
      { capture: true, signal },
    );
    navigation.addEventListener(
      "currententrychange",
      ({ from, navigationType }) => {
        if (navigationType !== "push") {
          return;
        }

        if (selected) {
          openedRows.set(from, selected);
        } else {
          openedRows.delete(from);
        }

        selected = undefined;
      },
      { signal },
    );

    const opened = openedRows.get(entry);

    if (opened) {
      const restore = () => {
        if (document.activeElement?.matches("h1[autofocus]")) {
          list
            .querySelector(`[data-work-row="${CSS.escape(opened)}"]`)
            ?.closest("a")
            ?.focus({ preventScroll: true });
        }
      };

      if (document.activeElement === document.body) {
        document.addEventListener("focusin", restore, { once: true, signal });
      } else {
        restore();
      }
    }

    return Component.noop;
  }),
);
