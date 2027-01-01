import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

function listBefore(link: HTMLAnchorElement) {
  const list = new URL(link.href);
  const tab = list.searchParams.get("tab");
  const underSection = `/${location.pathname.split("/")[1]}/`;
  const current = navigation.currentEntry?.index ?? 0;

  const before = navigation
    .entries()
    .slice(0, current)
    .flatMap((entry) => (entry.url === null ? [] : [{ key: entry.key, url: new URL(entry.url) }]))
    .findLast(
      ({ url }) => url.pathname === list.pathname || !url.pathname.startsWith(underSection),
    );

  const isList =
    before?.url.pathname === list.pathname &&
    before.url.searchParams.get("folders") === list.searchParams.get("folders") &&
    before.url.searchParams.get("directory") === list.searchParams.get("directory") &&
    before.url.searchParams.get("browse") === list.searchParams.get("browse") &&
    (tab === null || before.url.searchParams.get("tab") === tab);

  return isList ? before.key : undefined;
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
            navigation.traverseTo(list);
          }
        },
        { signal: listeners.signal },
      );

      return listeners;
    }),
    (listeners) => Effect.sync(() => listeners.abort()),
  ).pipe(Effect.as(Component.noop)),
);
