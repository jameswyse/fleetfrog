import * as Domain from "@alchemy.run/domain";
import { Equal, Layer, Schema, Struct } from "effect";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { Project, ProjectCommand, SavedLink } from "@fleetfrog/protocol/projects";

export const SavedProject = Schema.Struct({
  ...Project.fields,
  links: Schema.Array(SavedLink),
  awaitingFirstPath: Schema.optionalKey(Schema.Literal(true)),
  retired: Schema.Array(SavedLink.fields.linkId),
});
export type SavedProject = typeof SavedProject.Type;

export class EditConflict extends Domain.Rejection("EditConflict") {}
export class ProjectChanged extends Domain.Event("ProjectChanged", {
  owner: UserId,
  project: SavedProject,
}) {}
class ProjectDeleted extends Domain.Event("ProjectDeleted", {
  owner: UserId,
  projectId: Project.fields.projectId,
}) {}
export class EditProject extends Domain.Command("EditProject", {
  input: { owner: UserId, edit: ProjectCommand },
  events: [ProjectChanged, ProjectDeleted],
  rejects: [EditConflict],
}) {}

export function pathLinkId(edit: ProjectCommand) {
  return edit._tag === "Link" ||
    ((edit._tag === "AddReference" || edit._tag === "EditReference") &&
      edit.target._tag === "Folder")
    ? edit.linkId
    : undefined;
}

const State = Schema.Union([Schema.Null, SavedProject, Schema.Literal("deleted")]);

function decide(current: typeof State.Type, { owner, edit }: EditProject) {
  if (current === "deleted") {
    return edit._tag === "Create" ? [] : new EditConflict();
  }

  const version = (current?.revision ?? 0) + 1;
  const save = (project: SavedProject) => [new ProjectChanged({ owner, project })];

  if (edit._tag === "Create") {
    return current === null
      ? save({
          name: edit.name,
          projectId: edit.projectId,
          awaitingFirstPath: true,
          links: [],
          references: [],
          retired: [],
          revision: version,
        })
      : [];
  }

  if (current === null) {
    return new EditConflict();
  }

  if (edit._tag === "Delete") {
    return current.revision === edit.revision
      ? [new ProjectDeleted({ owner, projectId: edit.projectId })]
      : new EditConflict();
  }

  const next = {
    ...(pathLinkId(edit) ? Struct.omit(current, ["awaitingFirstPath"]) : current),
    revision: version,
  };

  if (edit._tag === "Rename") {
    return current.revision === edit.revision
      ? save({ ...next, name: edit.name })
      : new EditConflict();
  }

  const existing = current.links.find(({ linkId }) => linkId === edit.linkId);
  const reference = current.references.find(({ linkId }) => linkId === edit.linkId);
  const used = existing || reference || current.retired.includes(edit.linkId);

  if (edit._tag === "RemoveReference") {
    return reference?.revision === edit.revision
      ? save({
          ...next,
          references: current.references.filter((item) => item !== reference),
          retired: [...current.retired, edit.linkId],
        })
      : new EditConflict();
  }

  if (edit._tag === "AddReference" || edit._tag === "EditReference") {
    const duplicate = current.references.some(
      (item) =>
        item.linkId !== edit.linkId &&
        Equal.equals(item.target, edit.target) &&
        item.resource === edit.resource &&
        item.environment === edit.environment,
    );

    const updated = { ...Struct.omit(edit, ["_tag", "projectId", "commandId"]), revision: version };

    if (edit._tag === "AddReference") {
      return used || duplicate
        ? []
        : save({ ...next, references: [...current.references, updated] });
    }

    return reference?.revision !== edit.revision || duplicate
      ? new EditConflict()
      : save({
          ...next,
          references: current.references.map((item) => (item === reference ? updated : item)),
        });
  }

  if (edit._tag === "Link") {
    if (used || current.links.some(({ key }) => key === edit.key)) {
      return [];
    }

    return save({
      ...next,
      links: [
        ...current.links,
        { ...Struct.omit(edit, ["_tag", "projectId", "commandId"]), revision: version },
      ],
    });
  }

  if (existing?.revision !== edit.revision) {
    return new EditConflict();
  }

  if (edit._tag === "Unlink") {
    return save({
      ...next,
      links: current.links.filter((link) => link !== existing),
      retired: [...current.retired, edit.linkId],
    });
  }

  if (current.links.some((link) => link !== existing && link.key === edit.key)) {
    return new EditConflict();
  }

  return save({
    ...next,
    links: current.links.map((link) =>
      link === existing
        ? { ...link, ...Struct.omit(edit, ["_tag", "projectId", "commandId"]), revision: version }
        : link,
    ),
  });
}

export const projectKey = (owner: UserId, projectId: string) => `${owner}:${projectId}`;

export class ProjectRecord extends Domain.Aggregate("Project", {
  id: Schema.String,
  state: State,
  initial: null,
  commands: [EditProject],
  keyOf: ({ owner, edit }) => projectKey(owner, edit.projectId),
  decide: { EditProject: decide },
  evolve: { ProjectChanged: (_, event) => event.project, ProjectDeleted: () => "deleted" as const },
}) {}

export class OwnerProjects extends Domain.View("OwnerProjects", {
  version: 1,
  from: [ProjectRecord],
  key: UserId,
  keyOf: { ProjectChanged: ({ event }) => event.owner, ProjectDeleted: ({ event }) => event.owner },
  state: Schema.Array(SavedProject),
  initial: [],
  evolve: {
    ProjectDeleted: (projects, { projectId }) => projects.filter((p) => p.projectId !== projectId),
    ProjectChanged: (projects, { project }) => [
      ...projects.filter((p) => p.projectId !== project.projectId),
      project,
    ],
  },
}) {}

export class Projects extends Domain.Model("Projects", {
  aggregates: [ProjectRecord],
  views: [OwnerProjects],
}) {}
export const Handlers = Layer.empty;
