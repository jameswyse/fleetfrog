import { Struct } from "effect";

import { AppRoute, SessionOrigin } from "#/app/routes.ts";

import { projectTab } from "../projects/openedFrom.ts";
import { sessionsTab } from "../projects/OpenProjectList.ts";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionsRoute = Extract<AppRoute, { _tag: "Sessions" }>;

export const originOf = (search: SessionOrigin): SessionOrigin =>
  Struct.pick(search, Struct.keys(SessionOrigin.fields));

export function backFrom({
  route,
  overview,
}: {
  readonly route: SessionRoute;
  readonly overview: SessionsRoute;
}) {
  const { project, from } = route.search;

  if (project !== undefined) {
    return {
      route:
        from === "usage" ? projectTab(project, "usage") : sessionsTab(project, overview.search),
      label: "Back to project",
    };
  }

  return from === "usage"
    ? { route: AppRoute.Usage(), label: "Back to Usage" }
    : { route: overview, label: "All sessions" };
}
