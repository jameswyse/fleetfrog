import { defaultReadingRange } from "#/features/fleet/readingSeries.ts";
import { defaultMeasure, defaultRange } from "#/features/usage/usageView.ts";

import { AppRoute } from "./routes.ts";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

export const RememberingRoute = AppRoute.subset([
  "Usage",
  "Machine",
  "Project",
  "Repositories",
  "RepositoryGrid",
  "LocalWork",
  "PullRequests",
]);
export type RememberingRoute = typeof RememberingRoute.Type;

export function isLeavingOptionsOut(route: AppRoute): route is RememberingRoute {
  if (route._tag === "Project") {
    return route.search.tab === "usage" && route.search.measure === undefined;
  }

  return (
    route._tag === "Repositories" ||
    ((route._tag === "Usage" || route._tag === "Machine") && Object.keys(route.search).length === 0)
  );
}

export function withRememberedOptions(
  route: RememberingRoute,
  { usage, machine, repositoryView }: Pick<Preferences, "usage" | "machine" | "repositoryView">,
): RememberingRoute {
  const { range = defaultRange, by, measure, sort } = usage;

  switch (route._tag) {
    case "Repositories":
      return repositoryView === "grid" || Object.keys(route.search).length > 0
        ? AppRoute.RepositoryGrid({ search: route.search })
        : repositoryView === "pull-requests"
          ? AppRoute.PullRequests()
          : AppRoute.LocalWork();
    case "RepositoryGrid":
    case "PullRequests":
    case "LocalWork":
      return route;
    case "Usage":
      return AppRoute.Usage({
        search: {
          range,
          ...(by && { by }),
          ...(measure && { measure }),
          ...(sort && { sort: sort.by, ...(!sort.descending && { order: "ascending" }) }),
        },
      });
    case "Machine":
      return AppRoute.Machine({
        params: route.params,
        search: {
          range: machine.range ?? defaultReadingRange,
          ...(machine.metric && { metric: machine.metric }),
          ...(measure && { measure }),
        },
      });
    case "Project":
      return AppRoute.Project({
        params: route.params,
        search: { ...route.search, measure: measure ?? defaultMeasure },
      });

    default: {
      const _exhaustive: never = route;

      return _exhaustive;
    }
  }
}
