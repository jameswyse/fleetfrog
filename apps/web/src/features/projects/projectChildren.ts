import { Component } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";

import { RecentSessions } from "../sessions/RecentSessions.ts";
import { UsageSummary } from "../usage/UsageSummary.ts";
import { locked, Message, Page, type Model, type Snapshot } from "./directoryModel.ts";
import { ProjectEditor } from "./ProjectEditor.ts";
import { ProjectLinks } from "./ProjectLinks.ts";
import { namedProject, overviewRoute, type ProjectsRoute } from "./projectSelection.ts";
import { ProjectsFromRepositories } from "./ProjectsFromRepositories.ts";
import { ProjectSidebar } from "./ProjectSidebar.ts";
import { ProjectsOverview } from "./ProjectsOverview.ts";
import { ReferenceEditor } from "./ReferenceEditor.ts";
import { RepositoryEditor } from "./RepositoryEditor.ts";
import { RepositoryPicker } from "./RepositoryPicker.ts";

const severalMessages = {
  Saving: Message.CreatingSeveral(),
  Refused: Message.RefusedSeveral(),
  Created: Message.CreatedSeveral(),
  Cancelled: Message.Cancelled(),
};

export function projectChildren(
  model: Model,
  { owner, route }: { readonly owner: string; readonly route: ProjectsRoute },
  snapshot: Snapshot | null,
) {
  const { page, target } = model;
  const overview = overviewRoute(model, route);
  const projectId = namedProject(route);

  const blocked = locked(model);
  const common = { snapshot, blocked };

  const project = snapshot?.projects.find((p) => p.projectId === target);

  return {
    overview: Component.child(ProjectsOverview, {
      props: { ...common, owner, route: overview, shown: route._tag === "Projects" },
      onEmit: (event) => event,
    }),
    sidebar:
      projectId !== null &&
      Component.child(ProjectSidebar, {
        props: {
          snapshot,
          projectId,
          owner,
          overviewUrl: AppRoute.print(overview),
          blocked: blocked || page._tag !== "Browse",
        },
        onEmit: (event) => event,
      }),
    links:
      projectId !== null &&
      Component.child(ProjectLinks, {
        props: { ...common, projectId, managing: model.managing },
        onEmit: (event) => event,
      }),
    sessions:
      projectId !== null &&
      snapshot !== null &&
      Component.child(RecentSessions, {
        key: projectId,
        props: { owner, project: ProjectId.make(projectId), snapshot },
      }),
    usage:
      projectId !== null &&
      Component.child(UsageSummary, {
        key: projectId,
        props: {
          owner,
          of: { project: ProjectId.make(projectId) },
          titleClass: "font-semibold",
        },
      }),
    details:
      (page._tag === "Create" || page._tag === "Details") &&
      Component.child(ProjectEditor, {
        key: page._tag,
        props: { ...common, page, appearanceFailed: model.edit._tag === "PartialDetails" },
        onEmit: (event) => {
          if (event._tag === "RequestedRepositories") {
            return Message.Opened({ page: Page.CreateSeveral({ groupId: event.groupId }) });
          }

          return event._tag !== "RequestedDelete"
            ? event
            : project
              ? Message.Opened({ page: Page.Delete({ revision: project.revision }) })
              : Message.Cancelled();
        },
      }),
    several:
      page._tag === "CreateSeveral" &&
      snapshot !== null &&
      Component.child(ProjectsFromRepositories, {
        props: { owner, snapshot, groupId: page.groupId },
        onEmit: ({ _tag }) => severalMessages[_tag],
      }),
    reference:
      page._tag === "Reference" &&
      target !== null &&
      Component.child(ReferenceEditor, {
        key: target,
        props: { ...common, projectId: target, initial: page.value },
        onEmit: (event) => event,
      }),
    repository:
      page._tag === "Repository" &&
      target !== null &&
      Component.child(RepositoryEditor, {
        key: page.linkId,
        props: { ...common, projectId: target, page },
        onEmit: (event) => event,
      }),
    picker:
      page._tag === "LinkMany" &&
      target !== null &&
      Component.child(RepositoryPicker, {
        key: target,
        props: { ...common, projectId: target },
        onEmit: (event) => event,
      }),
  };
}
