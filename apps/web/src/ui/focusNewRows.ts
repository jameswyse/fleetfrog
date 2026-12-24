import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const rowControls = "li :is(a[href], button)";

function firstRowAfter(last: HTMLElement, list: HTMLElement) {
  const next = [...list.querySelectorAll<HTMLElement>(rowControls)].find(
    (control) => last.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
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

        if (list === null || last === undefined || !more.contains(document.activeElement)) {
          return;
        }

        const next = firstRowAfter(last, list) ?? last;

        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            next.focus();
          }
        });
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);
