import { AppRoute } from "#/app/routes.ts";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";

import type { ProjectTab } from "./projectTabs.ts";

export interface OpenedFrom {
  readonly project?: typeof ProjectId.Type;
}

export const openedFrom = (project: typeof ProjectId.Type | null | undefined): OpenedFrom =>
  project === null || project === undefined ? {} : { project };

export const projectTab = (projectId: typeof ProjectId.Type, tab: ProjectTab) =>
  AppRoute.Project({ params: { projectId }, search: { tab } });
