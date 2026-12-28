import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { OwnerDetail, OwnerEvent, ProjectChange } from "@fleetfrog/protocol/domain/hubEvent";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

export interface ProjectEntry {
  readonly event: OwnerEvent;
  readonly detail: Omit<OwnerDetail, "viaClient">;
}

const changes = {
  Link: "RepositoryLinked",
  Correct: "RepositoryChanged",
  Unlink: "RepositoryUnlinked",
  AddReference: "ReferenceAdded",
  EditReference: "ReferenceChanged",
  RemoveReference: "ReferenceRemoved",
  OrderServices: "ServicesOrdered",
} satisfies Record<Exclude<ProjectCommand["_tag"], "Create" | "Rename" | "Delete">, ProjectChange>;

export function describeEdit(
  edit: ProjectCommand,
  before: SavedProject | null,
  after: SavedProject | null,
): ProjectEntry | null {
  if (edit._tag === "Delete") {
    return before && !after
      ? { event: { _tag: "ProjectDeleted" }, detail: { name: before.name } }
      : null;
  }

  if (edit._tag === "Create") {
    return after && !before
      ? { event: { _tag: "ProjectCreated" }, detail: { name: after.name } }
      : null;
  }

  if (!before || !after || after.revision <= before.revision) {
    return null;
  }

  return edit._tag === "Rename"
    ? {
        event: { _tag: "ProjectRenamed" },
        detail: { name: after.name, previousName: before.name },
      }
    : {
        event: { _tag: "ProjectChanged" },
        detail: { name: after.name, change: changes[edit._tag] },
      };
}
