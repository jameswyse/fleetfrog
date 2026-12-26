import { FolderCog } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { openInNewTab, type MenuSections } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";

import { moveToGroup } from "../groups/moveToGroup.ts";
import { detailsPage } from "./detailsPage.ts";
import { icon } from "./directoryIcons.ts";
import { Page, type Snapshot } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

import type { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { Project } from "@fleetfrog/protocol/projects";

type Open<M> = (event: { page: Page; projectId?: string }) => M;

export function groupOf(snapshot: Snapshot | null, projectId: string) {
  return (
    snapshot?.directory.appearances.find((item) => item.projectId === projectId)?.groupId ?? null
  );
}

export function projectMenu<M>(
  h: Html.H<M>,
  project: Project,
  options: {
    readonly snapshot: Snapshot;
    readonly onOpen: Open<M>;
    readonly onMove: (groupId: string | null) => M;
  },
): MenuSections<M> {
  const { snapshot, onOpen, onMove } = options;
  const { projectId } = project;

  return [
    [
      openInNewTab(h, AppRoute.Project.href({ params: { projectId } })),
      {
        kind: "action",
        label: "Open project",
        icon: icon(h, "project"),
        onPick: onOpen({ page: Page.Browse(), projectId }),
      },
    ],
    [
      {
        kind: "action",
        label: "Edit project",
        opensDialog: true,
        icon: icon(h, "edit"),
        onPick: onOpen({ page: detailsPage(snapshot, project), projectId }),
      },
      ...moveToGroup(h, {
        groups: snapshot.directory.groups,
        groupId: groupOf(snapshot, projectId),
        onMove,
      }),
    ],
    [
      {
        kind: "action",
        label: "Delete project",
        opensDialog: true,
        icon: icon(h, "trash"),
        destructive: true,
        onPick: onOpen({ page: Page.Delete({ revision: project.revision }), projectId }),
      },
    ],
  ];
}

export function projectGroupMenu<M>(
  h: Html.H<M>,
  group: DirectoryGroup,
  options: { readonly onOpen: Open<M>; readonly onEdit: M; readonly onManage: M },
): MenuSections<M> {
  return [
    [
      {
        kind: "action",
        label: "Create project here",
        opensDialog: true,
        icon: icon(h, "plus"),
        onPick: options.onOpen({ page: Page.Create({ groupId: group.id }) }),
      },
      {
        kind: "action",
        label: "Edit group",
        opensDialog: true,
        icon: icon(h, "edit"),
        onPick: options.onEdit,
      },
      {
        kind: "action",
        label: "Manage groups",
        opensDialog: true,
        icon: Icon(h, FolderCog),
        onPick: options.onManage,
      },
    ],
  ];
}
