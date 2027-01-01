import { AppRoute } from "#/app/routes.ts";
import { PageTabs } from "#/ui/PageTabs.ts";

import type { Html } from "effect/ui/html";

import type { RepositoryView } from "@fleetfrog/protocol/domain/preferences";

export function repositoryViews<M>(
  h: Html.H<M>,
  current: typeof RepositoryView.Type | "clean-up",
  { admin }: { readonly admin: boolean },
) {
  return h.div.class("pb-px").children(
    PageTabs(h, {
      label: "Repos view",
      tabs: [
        { label: "Local work", current: current === "local-work", href: AppRoute.LocalWork.href() },
        {
          label: "Pull requests",
          current: current === "pull-requests",
          href: AppRoute.PullRequests.href(),
        },
        { label: "Grid", current: current === "grid", href: AppRoute.RepositoryGrid.href() },
        ...(admin
          ? [{ label: "Clean up", current: current === "clean-up", href: AppRoute.CleanUp.href() }]
          : []),
      ],
    }),
  );
}
