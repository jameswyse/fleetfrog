import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export const ProjectsRoute = AppRoute.subset(["Projects", "Groups"]);
export type ProjectsRoute = typeof ProjectsRoute.Type;

const noSessions = {
  view: undefined,
  list: undefined,
  session: undefined,
  from: undefined,
  event: undefined,
  offset: undefined,
};

export function hasProject(snapshot: ProjectSnapshot, projectId: string | null) {
  return snapshot.projects.some((project) => project.projectId === projectId);
}

export function namedProject(route: ProjectsRoute) {
  return route._tag === "Projects" ? (route.search.project ?? null) : null;
}

export function shownProject(route: ProjectsRoute, snapshot: ProjectSnapshot | null) {
  const named = namedProject(route);

  return route._tag === "Groups" || snapshot === null || hasProject(snapshot, named)
    ? named
    : (snapshot.projects[0]?.projectId ?? null);
}

export function sessionsProject(route: ProjectsRoute) {
  return route._tag === "Projects" && route.search.view !== undefined ? namedProject(route) : null;
}

export function openProject(
  route: ProjectsRoute,
  projectId: string | null,
  history: "push" | "replace",
) {
  return route._tag === "Projects"
    ? [
        Router.patchSearch(
          AppRoute,
          route,
          { ...noSessions, project: projectId ?? undefined },
          { history },
        ).pipe(Command.asNoop),
      ]
    : [];
}

export function openSessions(route: Extract<ProjectsRoute, { _tag: "Projects" }>, project: string) {
  return Router.patchSearch(
    AppRoute,
    route,
    { ...noSessions, project, view: "sessions", list: project },
    { history: "push" },
  ).pipe(Command.asNoop);
}
