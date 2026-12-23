import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

function listBefore(link: HTMLAnchorElement) {
  const underList = `${new URL(link.href).pathname}/`;
  const current = navigation.currentEntry?.index ?? 0;

  const before = navigation
    .entries()
    .slice(0, current)
    .findLast(({ url }) => url === null || !new URL(url).pathname.startsWith(underList));

  return before?.url === link.href ? before : undefined;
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
