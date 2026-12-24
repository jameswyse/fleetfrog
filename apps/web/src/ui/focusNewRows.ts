import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const rowControls = "li :is(a[href], button)";

function firstRowAfter(last: HTMLElement | undefined, list: HTMLElement) {
  const next = [...list.querySelectorAll<HTMLElement>(rowControls)].find(
    (control) =>
      last === undefined ||
      last.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

  return next?.closest("li")?.querySelector<HTMLElement>("a[href]") ?? next;
}

export const focusNewRows = Mount.make("FocusNewRows", {}, (more: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listeners = new AbortController();
      let list: HTMLElement | null = null;
      let last: HTMLElement | undefined;

      window.addEventListener(
        "click",
        ({ target }) => {
          if (target instanceof Node && more.contains(target)) {
            list = more.parentElement;
            last = [...(list?.querySelectorAll<HTMLElement>(rowControls) ?? [])].findLast(
              (control) => !more.contains(control),
            );
          }
        },
        { capture: true, signal: listeners.signal },
      );

      return () => {
        listeners.abort();

        const clicked = list;

        if (clicked === null || !more.contains(document.activeElement)) {
          return;
        }

        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            const next = firstRowAfter(last, clicked) ?? last;

            (next ?? clicked.querySelector<HTMLElement>('input[type="search"]'))?.focus();
          }
        });
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);
