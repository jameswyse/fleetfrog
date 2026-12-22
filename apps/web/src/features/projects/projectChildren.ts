import { Component } from "effect/ui";

import { locked, Message, Page, type ShownModel, type Snapshot } from "./directoryModel.ts";
import { GroupEditor } from "./GroupEditor.ts";
import { ProjectEditor } from "./ProjectEditor.ts";
import { ProjectLinks } from "./ProjectLinks.ts";
import { ProjectList } from "./ProjectList.ts";
import { ReferenceEditor } from "./ReferenceEditor.ts";
import { RepositoryEditor } from "./RepositoryEditor.ts";
import { RepositoryPicker } from "./RepositoryPicker.ts";

export function projectChildren(model: ShownModel, snapshot: Snapshot | null) {
  const { page, projectId, target, reveal } = model;

  const blocked = locked(model);
  const common = { snapshot, blocked };

  const project = snapshot?.projects.find((p) => p.projectId === target);

  const list =
    page._tag !== "Groups" &&
    page._tag !== "Group" &&
    Component.child(ProjectList, {
      props: {
        snapshot,
        blocked: blocked || page._tag !== "Browse",
        panel: page._tag !== "Browse" ? "Editor" : model.managing ? "Manage" : "Browse",
        projectId,
        reveal,
      },
      onEmit: (event) => event,
    });

  return {
    list,
    links:
      projectId !== null &&
      Component.child(ProjectLinks, {
        props: { ...common, projectId, managing: model.managing },
        onEmit: (event) => event,
      }),
    details:
      (page._tag === "Create" || page._tag === "Details") &&
      Component.child(ProjectEditor, {
        key: page._tag,
        props: { ...common, page, appearanceFailed: model.edit._tag === "PartialDetails" },
        onEmit: (event) =>
          event._tag !== "RequestedDelete"
            ? event
            : project
              ? Message.Opened({ page: Page.Delete({ revision: project.revision }) })
              : Message.Cancelled(),
      }),
    group:
      page._tag === "Group" &&
      Component.child(GroupEditor, {
        props: { ...common, original: page.original, confirm: page.confirm },
        onEmit: (event) => event,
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
