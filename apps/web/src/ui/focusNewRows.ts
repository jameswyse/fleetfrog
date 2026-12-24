import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";

export const rowControls = "li :is(a[href], button), li[tabindex]";

function firstRowAfter(last: HTMLElement | undefined, list: HTMLElement, rows: string) {
  const next = [...list.querySelectorAll<HTMLElement>(rows)].find(
    (control) =>
      last === undefined ||
      last.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

  return next?.closest("li")?.querySelector<HTMLElement>("a[href]") ?? next;
}

export const focusNewRows = Mount.make(
  "FocusNewRows",
  { args: { rows: Schema.String } },
  (more: HTMLElement, { rows }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = new AbortController();
        let list: HTMLElement | null = null;
        let last: HTMLElement | undefined;
        let through: string | undefined;

        window.addEventListener(
          "click",
          ({ target }) => {
            if (target instanceof Node && more.contains(target)) {
              list = more.parentElement;
              last = [...(list?.querySelectorAll<HTMLElement>(rows) ?? [])].findLast(
                (control) => !more.contains(control),
              );
              through = last?.dataset.through;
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
              const lastGrew = last?.dataset.through !== through;

              const next =
                (lastGrew ? last : firstRowAfter(last, clicked, rows)) ??
                last ??
                clicked.querySelector<HTMLElement>('input[type="search"]') ??
                clicked;

              next.focus({ preventScroll: next === clicked });
            }
          });
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.as(Component.noop)),
);
