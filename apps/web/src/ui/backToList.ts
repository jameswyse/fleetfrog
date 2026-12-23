import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

function listBefore(link: HTMLAnchorElement) {
  const list = new URL(link.href).pathname;
  const underSection = `/${location.pathname.split("/")[1]}/`;
  const current = navigation.currentEntry?.index ?? 0;

  const pathOf = ({ url }: NavigationHistoryEntry) => (url === null ? null : new URL(url).pathname);

  const before = navigation
    .entries()
    .slice(0, current)
    .findLast((entry) => !pathOf(entry)?.startsWith(underSection));

  return before !== undefined && pathOf(before) === list ? before : undefined;
}

export const backToList = Mount.make("BackToList", {}, (link: HTMLAnchorElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listeners = new AbortController();

      link.addEventListener(
        "click",
        (event) => {
          const { button, metaKey, ctrlKey, shiftKey, altKey } = event;

          if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) {
            return;
          }

          const list = "navigation" in globalThis ? listBefore(link) : undefined;

          if (list) {
            event.preventDefault();
            navigation.traverseTo(list.key);
          }
        },
        { signal: listeners.signal },
      );

      return listeners;
    }),
    (listeners) => Effect.sync(() => listeners.abort()),
  ).pipe(Effect.as(Component.noop)),
);
