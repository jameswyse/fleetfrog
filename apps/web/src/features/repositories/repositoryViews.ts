import { AppRoute } from "#/app/routes.ts";
import { ViewSwitch } from "#/ui/ViewSwitch.ts";

import type { Html } from "effect/ui/html";

import type { RepositoryView } from "@fleetfrog/protocol/domain/preferences";

export function repositoryViews<M>(
  h: Html.H<M>,
  current: typeof RepositoryView.Type | "clean-up",
  { admin }: { readonly admin: boolean },
) {
  return ViewSwitch(h, {
    label: "Repos view",
    views: [
      { label: "Local work", isShown: current === "local-work", href: AppRoute.LocalWork.href() },
      {
        label: "Pull requests",
        isShown: current === "pull-requests",
        href: AppRoute.PullRequests.href(),
      },
      { label: "Grid", isShown: current === "grid", href: AppRoute.RepositoryGrid.href() },
      ...(admin
        ? [{ label: "Clean up", isShown: current === "clean-up", href: AppRoute.CleanUp.href() }]
        : []),
    ],
  });
}
