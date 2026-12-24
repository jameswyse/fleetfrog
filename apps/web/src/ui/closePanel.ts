import { Effect } from "effect";
import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

function entryWithoutPanel(href: string) {
  if (!("navigation" in globalThis)) {
    return undefined;
  }

  const closed = new URL(href, location.href);
  const current = navigation.currentEntry?.index ?? 0;
  const before = navigation.entries().slice(0, current).toReversed();

  const left = before.findIndex(
    ({ url }) => url === null || new URL(url).pathname !== closed.pathname,
  );

  return before.slice(0, left === -1 ? undefined : left).find(({ url }) => url === closed.href);
}

export class ClosePanel extends Command.Service<ClosePanel>()("web/ClosePanel", {
  args: { closed: AppRoute },
}) {
  static readonly layer = this.toLayer(
    Effect.map(Router.Router, (router) => ({ closed }) => {
      const entry = entryWithoutPanel(AppRoute.print(closed));

      return entry === undefined
        ? router.replace(closed).pipe(Effect.asVoid)
        : Effect.sync(() => {
            navigation.traverseTo(entry.key);
          });
    }),
  );
}

export function closePanel(closed: AppRoute) {
  return ClosePanel.make({ closed }).pipe(Command.asNoop);
}
