import { Effect } from "effect";
import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

function entryWithoutPanel(href: string) {
  if (!("navigation" in globalThis)) {
    return undefined;
  }

  const closed = new URL(href, location.href);

  const panelKeys = [...new URL(location.href).searchParams.keys()].filter(
    (key) => !closed.searchParams.has(key),
  );

  const current = navigation.currentEntry?.index ?? 0;

  for (const entry of navigation.entries().slice(0, current).toReversed()) {
    const url = entry.sameDocument && entry.url !== null ? new URL(entry.url) : null;

    if (url?.pathname !== closed.pathname) {
      return undefined;
    }

    if (!panelKeys.some((key) => url.searchParams.has(key))) {
      return entry;
    }
  }

  return undefined;
}

export class ClosePanel extends Command.Service<ClosePanel>()("web/ClosePanel", {
  args: { closed: AppRoute },
}) {
  static readonly layer = this.toLayer(
    Effect.map(Router.Router, (router) => ({ closed }) => {
      const href = AppRoute.print(closed);
      const entry = entryWithoutPanel(href);

      if (entry === undefined) {
        return router.replace(closed);
      }

      return Effect.tryPromise({
        try: async () => {
          await navigation.traverseTo(entry.key).finished;
        },
        catch: () => "Interrupted" as const,
      }).pipe(
        Effect.andThen(entry.url === location.origin + href ? Effect.void : router.replace(closed)),
        Effect.ignore,
      );
    }),
  );
}

export function closePanel(closed: AppRoute) {
  return ClosePanel.make({ closed }).pipe(Command.asNoop);
}
