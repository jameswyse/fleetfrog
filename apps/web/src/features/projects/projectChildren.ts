import { Component } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import { locked, Message, Page, type Model, type Snapshot } from "./directoryModel.ts";
import { ProjectEditor } from "./ProjectEditor.ts";
import { ProjectResources } from "./ProjectResources.ts";
import { namedProject, overviewRoute, type ProjectsRoute } from "./projectSelection.ts";
import { ProjectsFromRepositories } from "./ProjectsFromRepositories.ts";
import { ProjectSidebar } from "./ProjectSidebar.ts";
import { ProjectsOverview } from "./ProjectsOverview.ts";
import { ReferenceEditor } from "./ReferenceEditor.ts";
import { RepositoryEditor } from "./RepositoryEditor.ts";
import { RepositoryPicker } from "./RepositoryPicker.ts";

import type { ListEvents } from "./projectMoves.ts";

const severalMessages = {
  Saving: Message.CreatingSeveral(),
  Refused: Message.RefusedSeveral(),
  Created: Message.CreatedSeveral(),
  Cancelled: Message.Cancelled(),
};

const fromList = (event: typeof ListEvents.Type) =>
  event._tag === "Opened" ? Message.Opened({ ...event, fromList: true }) : event;

export function projectChildren(
  model: Model,
  {
    owner,
    route,
    admin,
  }: { readonly owner: string; readonly route: ProjectsRoute; readonly admin: boolean },
  snapshot: Snapshot | null,
) {
  const { page, target } = model;
  const overview = overviewRoute(model, route);
  const projectId = namedProject(route);

  const blocked = locked(model);
  const busy = blocked || page._tag !== "Browse";
  const common = { snapshot, blocked };

  const project = snapshot?.projects.find((p) => p.projectId === target);

  return {
    overview: Component.child(ProjectsOverview, {
      props: { ...common, busy, owner, admin, route: overview, shown: route._tag === "Projects" },
      onEmit: fromList,
    }),
    sidebar:
      projectId !== null &&
      Component.child(ProjectSidebar, {
        props: {
          snapshot,
          projectId,
          owner,
          overviewUrl: AppRoute.print(overview),
          blocked: busy,
          detailSearch:
            route._tag === "Project" &&
            (route.search.tab === "sessions" ||
              route.search.tab === "library" ||
              (route.search.tab === "repositories" &&
                !route.search.repo &&
                snapshot !== null &&
                snapshot.projects.some((p) => p.projectId === projectId && p.links.length > 0))),
        },
        onEmit: fromList,
      }),
    resources:
      route._tag === "Project" &&
      Component.child(ProjectResources, {
        props: { ...common, projectId: route.params.projectId },
        onEmit: (event) => event,
      }),
    details:
      (page._tag === "Create" || page._tag === "Details") &&
      Component.child(ProjectEditor, {
        key: page._tag,
        props: { ...common, page },
        onEmit: (event) => {
          if (event._tag === "RequestedRepositories") {
            return Message.Opened({ page: Page.CreateSeveral({ groupId: event.groupId }) });
          }

          return event._tag !== "RequestedDelete"
            ? event
            : project
              ? Message.Opened({
                  page: Page.Delete({ revision: project.revision }),
                  projectId: project.projectId,
                  fromList: model.fromList,
                })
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
