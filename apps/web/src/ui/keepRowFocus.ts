import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const rowLinks = "li a[href]";

export const keepRowFocus = Mount.make("KeepRowFocus", {}, (list: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      const { signal } = listening;

      let focused: {
        readonly link: HTMLElement;
        readonly key: string | undefined;
        readonly toggle: boolean;
        at: number;
      } | null = null;

      const links = () => [...list.querySelectorAll<HTMLElement>(rowLinks)];

      list.addEventListener(
        "focusin",
        ({ target }) => {
          const row = target instanceof Element ? target.closest("li") : null;
          const link = row?.querySelector<HTMLElement>("a[href]");
          const toggle = target instanceof Element && target.matches("button[aria-expanded]");
          focused = link
            ? { link, key: row?.dataset.rowKey, toggle, at: links().indexOf(link) }
            : null;
        },
        { signal },
      );

      list.addEventListener(
        "focusout",
        () => {
          const left = focused;

          queueMicrotask(() => {
            if (left === focused && left?.link.isConnected && !list.matches(":focus-within")) {
              focused = null;
            }
          });
        },
        { signal },
      );

      const observer = new MutationObserver(() => {
        if (focused === null) {
          return;
        }

        const rows = links();

        if (focused.link.isConnected) {
          focused.at = rows.indexOf(focused.link);
        } else {
          const { key, at, toggle } = focused;

          const moved =
            key === undefined
              ? undefined
              : rows.find((link) => link.closest("li")?.dataset.rowKey === key);

          const button = toggle
            ? moved?.parentElement?.querySelector<HTMLButtonElement>("button[aria-expanded]")
            : null;

          const next = button ?? moved ?? rows[Math.min(at, rows.length - 1)];
          focused = null;

          if (document.activeElement === document.body) {
            (next ?? list.querySelector<HTMLElement>("button, a[href]"))?.focus();
          }
        }
      });

      observer.observe(list, { childList: true, subtree: true });

      return () => {
        observer.disconnect();
        listening.abort();
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);
