import { Struct } from "effect";

import { AppRoute, SessionOrigin } from "#/app/routes.ts";

import { libraryTab, sessionsTab } from "../projects/OpenProjectList.ts";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionsRoute = Extract<AppRoute, { _tag: "Sessions" }>;
type LibraryRoute = Extract<AppRoute, { _tag: "Library" }>;

export const originOf = (search: SessionOrigin): SessionOrigin =>
  Struct.pick(search, Struct.keys(SessionOrigin.fields));

export function backFrom({
  route,
  overview,
  library,
}: {
  readonly route: SessionRoute;
  readonly overview: SessionsRoute;
  readonly library: LibraryRoute;
}) {
  const { project, from } = route.search;
  const inProject = (tab: AppRoute) => ({ route: tab, label: "Back to project" });

  switch (from) {
    case "insights":
      return {
        route: AppRoute.Insights({ search: route.search.insights ?? {} }),
        label: "Back to Insights",
      };
    case "usage":
      return project === undefined
        ? { route: AppRoute.Usage({ search: route.search.usage ?? {} }), label: "Back to Usage" }
        : inProject(
            AppRoute.Project({
              params: { projectId: project },
              search: { tab: "usage", ...route.search.usage },
            }),
          );
    case "library":
      return project === undefined
        ? { route: library, label: "Back to the Library" }
        : inProject(libraryTab(project, library.search));
    case undefined:
      return project === undefined
        ? { route: overview, label: "All sessions" }
        : inProject(sessionsTab(project, overview.search));

    default: {
      const _exhaustive: never = from;

      return _exhaustive;
    }
  }
}
