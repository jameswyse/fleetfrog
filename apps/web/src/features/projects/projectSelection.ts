import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export const OverviewRoute = AppRoute.subset(["Projects"]);
export type OverviewRoute = typeof OverviewRoute.Type;

export const ProjectsRoute = AppRoute.subset(["Projects", "Project"]);
export type ProjectsRoute = typeof ProjectsRoute.Type;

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

export function sessionsRoute(route: ProjectsRoute) {
  return route._tag === "Project" && route.search.view !== undefined ? route : null;
}

export function openProject(projectId: string) {
  return Router.push(AppRoute, AppRoute.Project({ params: { projectId } })).pipe(Command.asNoop);
}

export function openSessions(projectId: string) {
  return Router.push(
    AppRoute,
    AppRoute.Project({ params: { projectId }, search: { view: "sessions", list: projectId } }),
  ).pipe(Command.asNoop);
}

export function leaveProject(overview: OverviewRoute) {
  return Router.replace(AppRoute, overview).pipe(Command.asNoop);
}
