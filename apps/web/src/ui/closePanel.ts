import { Effect } from "effect";
import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

function entryBefore() {
  return "navigation" in globalThis
    ? navigation.entries()[(navigation.currentEntry?.index ?? 0) - 1]
    : undefined;
}

export class ClosePanel extends Command.Service<ClosePanel>()("web/ClosePanel", {
  args: { closed: AppRoute },
}) {
  static readonly layer = this.toLayer(
    Effect.map(Router.Router, (router) => ({ closed }) => {
      const before = entryBefore();

      const fromRepositoryList =
        closed._tag === "RepositoryGrid" &&
        before?.url &&
        [AppRoute.LocalWork.href(), AppRoute.PullRequests.href(), AppRoute.CleanUp.href()].includes(
          new URL(before.url).pathname,
        );

      return before?.sameDocument &&
        (fromRepositoryList || before.url === location.origin + AppRoute.print(closed))
        ? Effect.sync(() => {
            navigation.traverseTo(before.key);
          })
        : router.replace(closed).pipe(Effect.asVoid);
    }),
  );
}

export function closePanel(closed: AppRoute) {
  return ClosePanel.make({ closed }).pipe(Command.asNoop);
}
