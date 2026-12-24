import { Effect } from "effect";
import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

function entryWithoutPanel(href: string) {
  if (!("navigation" in globalThis)) {
    return undefined;
  }

  const entry = navigation.entries()[(navigation.currentEntry?.index ?? 0) - 1];

  if (!entry?.sameDocument || entry.url === null) {
    return undefined;
  }

  const closed = new URL(href, location.href);
  const before = new URL(entry.url);

  const hasPanel = [...new URL(location.href).searchParams.keys()].some(
    (key) => !closed.searchParams.has(key) && before.searchParams.has(key),
  );

  return before.pathname === closed.pathname && !hasPanel ? entry : undefined;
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
