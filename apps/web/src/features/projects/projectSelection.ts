import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export const OverviewRoute = AppRoute.subset(["Projects"]);
export type OverviewRoute = typeof OverviewRoute.Type;

export const ProjectsRoute = AppRoute.subset(["Projects", "Project"]);
export type ProjectsRoute = typeof ProjectsRoute.Type;

export type ProjectRoute = Extract<ProjectsRoute, { _tag: "Project" }>;

export function hasProject(snapshot: ProjectSnapshot, projectId: string) {
  return snapshot.projects.some((project) => project.projectId === projectId);
}

export function overviewRoute(
  { overview }: { readonly overview: OverviewRoute },
  route: ProjectsRoute,
): OverviewRoute {
  return route._tag === "Projects" ? route : overview;
}

export function namedProject(route: ProjectsRoute) {
  return route._tag === "Project" ? route.params.projectId : null;
}

export function sameTab(route: ProjectsRoute, previous: ProjectsRoute) {
  return (
    route._tag === previous._tag &&
    (route._tag !== "Project" ||
      previous._tag !== "Project" ||
      route.search.tab === previous.search.tab)
  );
}

export function namesItem(route: ProjectsRoute) {
  return (
    route._tag === "Project" &&
    (route.search.record !== undefined ||
      route.search.problem !== undefined ||
      route.search.repo !== undefined)
  );
}

export function openProject(projectId: string) {
  return Router.push(AppRoute, AppRoute.Project({ params: { projectId } })).pipe(Command.asNoop);
}

export function leaveProject(overview: OverviewRoute) {
  return Router.replace(AppRoute, overview).pipe(Command.asNoop);
}
