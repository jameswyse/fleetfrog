import { ProjectId } from "@fleetfrog/protocol/domain/history";

import { ProjectOverview } from "./overview/ProjectOverview.ts";
import { ProjectProblems } from "./ProjectProblems.ts";
import { ProjectRecords } from "./ProjectRecords.ts";
import { ProjectRepositories } from "./repositories/ProjectRepositories.ts";
import { ProjectLibrary } from "./tabs/ProjectLibrary.ts";
import { ProjectSessions } from "./tabs/ProjectSessions.ts";
import { ProjectUsage } from "./tabs/ProjectUsage.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Project } from "@fleetfrog/protocol/projects";

import type { Message, Snapshot } from "./directoryModel.ts";
import type { ProjectRoute } from "./projectSelection.ts";

export function projectTabContent(
  h: Html.H<Message>,
  options: {
    readonly owner: string;
    readonly route: ProjectRoute;
    readonly project: Project;
    readonly snapshot: Snapshot;
    readonly blocked: boolean;
    readonly links: View.Content<Message> | null;
  },
) {
  const { owner, route, project, snapshot, blocked, links } = options;
  const { machines } = snapshot;
  const { projectId } = project;
  const historyId = ProjectId.make(projectId);

  const content = {
    overview: () =>
      ProjectOverview(h, {
        key: projectId,
        props: { owner, project, machines, blocked },
        onEmit: (event) => event,
      }),
    records: () =>
      ProjectRecords(h, { key: projectId, props: { owner, projectId, machines, route } }),
    problems: () =>
      ProjectProblems(h, { key: projectId, props: { owner, projectId, machines, route } }),
    repositories: () => ProjectRepositories(h, { key: projectId, props: { project, route } }),
    sessions: () => ProjectSessions(h, { key: projectId, props: { owner, project: historyId } }),
    library: () => ProjectLibrary(h, { key: projectId, props: { owner, project: historyId } }),
    usage: () => ProjectUsage(h, { key: projectId, props: { owner, route, snapshot } }),
    links: () => links,
  };

  return content[route.search.tab ?? "overview"]();
}
