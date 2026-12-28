import { Data, Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { WriteRejected, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { RepositoryKey, RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  RepositoryGroup,
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { isDraggedHeading, type GroupDrag } from "../groups/groupDrag.ts";
import {
  deleteGroup,
  dropRepository,
  moveToGroup,
  placeGroup,
  setCollapsed,
  setPinned,
  setHidden,
} from "./layoutChanges.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { GroupChanges, applyGroups } from "./repositoryGroups.ts";
import { arrangeRepositories, pinnedSectionId } from "./repositoryLayout.ts";
import { RepositoryLayoutService } from "./RepositoryLayoutService.ts";

import type { WriteProblem } from "#/rpc/lateFailures.ts";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { ArrangedSection } from "./repositoryLayout.ts";

export const Filter = Schema.Literals(["all", "changes", "out-of-sync"]);

export const GridFilter = Schema.Literals([...Filter.literals, "hidden"]);

export const GridOptions = Schema.Struct({
  fleet: RepositoryFleet,
  layout: RepositoryLayout,
  live: Schema.Boolean,
  filter: GridFilter,
  query: Schema.String,
});

type Dragged = Data.TaggedEnum<{
  Repository: { readonly repository: Repository };
  Group: { readonly groupId: RepositoryGroupId };
}>;

const Dragged = Data.taggedEnum<Dragged>();

function findDragged({ fleet, layout }: typeof GridOptions.Type, drag: GroupDrag | null) {
  const group = layout.groups.find(({ id }) => isDraggedHeading(id, drag));

  if (group) {
    return Dragged.Group({ groupId: group.id });
  }

  const repository = fleet.repositories.find(({ key }) => key === drag?.id);

  return repository ? Dragged.Repository({ repository }) : null;
}

export const GridEdit = Schema.TaggedUnion({
  Delete: { id: RepositoryGroupId },
  Display: {
    groups: Schema.optionalKey(GroupChanges),
    sort: Schema.optionalKey(RepositorySort),
    groupByOwner: Schema.optionalKey(Schema.Boolean),
  },
  Hide: { key: RepositoryKey, hidden: Schema.Boolean },
  Pin: { key: RepositoryKey, pinned: Schema.Boolean },
  Move: { key: RepositoryKey, groupId: Schema.NullOr(RepositoryGroupId) },
  Collapse: { id: Schema.String, collapsed: Schema.Boolean },
  Place: {
    groupId: RepositoryGroupId,
    targetId: RepositoryGroupId,
    side: Schema.Literals(["Before", "After"]),
  },
  Drop: {
    repository: Schema.Struct({ key: RepositoryKey, identity: RepositoryIdentity }),
    id: Schema.String,
    section: Schema.TaggedUnion({
      Pinned: {},
      Group: { group: RepositoryGroup },
      Owner: { owner: Schema.String, identity: RepositoryIdentity },
      Rest: { title: Schema.String },
    }),
  },
});

export const Placement = Schema.Union([
  GridEdit.cases.Pin,
  GridEdit.cases.Move,
  GridEdit.cases.Hide,
]);

type DropTarget = Pick<ArrangedSection, "id" | "section">;

const pinnedTarget: DropTarget = { id: pinnedSectionId, section: { _tag: "Pinned" } };

function dropEdit(
  layout: RepositoryLayout,
  dragged: Dragged,
  { id, section }: DropTarget,
): typeof GridEdit.Type | null {
  if (dragged._tag === "Repository") {
    const { key, identity } = dragged.repository;

    return dropRepository(layout, dragged.repository, { id, section }) === null
      ? null
      : { _tag: "Drop", repository: { key, identity }, id, section };
  }

  if (section._tag !== "Group" || dragged.groupId === section.group.id) {
    return null;
  }

  const ids = layout.groups.map((group) => group.id);
  const side = ids.indexOf(dragged.groupId) < ids.indexOf(section.group.id) ? "After" : "Before";

  return { _tag: "Place", groupId: dragged.groupId, targetId: section.group.id, side };
}

export function gridLayout(options: typeof GridOptions.Type, drag: GroupDrag | null) {
  const { fleet, layout, filter, query } = options;
  const searching = query.trim() !== "";
  const hidden = new Set(layout.hidden);
  const dragged = findDragged(options, drag);

  const arrangement = arrangeRepositories({
    repositories: fleet.repositories,
    layout,
    matches: (repository) => repositoryMatches({ repository, filter, query, hidden }),
    filtering: searching || filter !== "all",
    searching: searching || filter === "hidden",
    dragging: dragged?._tag === "Repository" ? dragged.repository : null,
  });

  const pinnable =
    dragged?._tag === "Repository" &&
    !arrangement.sections.some(({ id }) => id === pinnedSectionId);

  const landing = (list: string | null) => {
    const target =
      arrangement.sections.find(({ id }) => id === list) ??
      (pinnable && list === pinnedSectionId ? pinnedTarget : undefined);

    return dragged && target ? dropEdit(layout, dragged, target) : null;
  };

  const allHidden =
    hidden.size > 0 &&
    !searching &&
    filter !== "hidden" &&
    fleet.repositories.every(({ key }) => hidden.has(key));

  return { arrangement, pinnable, landing, allHidden };
}

export const LayoutError = Schema.Union([
  HubRequestFailed,
  HubRequestUnconfirmed,
  Schema.TaggedStruct("WriteRejected", {
    reason: Schema.Literals([
      "ViewerChanged",
      "LayoutBusy",
      "MissingGroup",
      "DuplicateName",
      "EmptyName",
    ]),
  }),
]);

export function layoutFailure(error: typeof LayoutError.Type) {
  if (error._tag !== "WriteRejected") {
    return error.message;
  }

  switch (error.reason) {
    case "ViewerChanged":
      return "You switched accounts before this change was saved.";
    case "LayoutBusy":
      return "Your layout kept changing in another tab or device. Try again.";
    case "MissingGroup":
      return "This group no longer exists.";
    case "DuplicateName":
      return "You already have a group with that name. Choose another name.";
    case "EmptyName":
      return "Enter a name for the group.";

    default: {
      const _exhaustive: never = error.reason;

      return _exhaustive;
    }
  }
}

export const layoutProblem = (error: typeof LayoutError.Type): WriteProblem =>
  error._tag === "HubRequestUnconfirmed"
    ? { _tag: "Unconfirmed" }
    : { _tag: "Refused", reason: layoutFailure(error) };

export const Aliases = Schema.Array(Schema.NonEmptyArray(RepositoryKey));

export function applyGridEdit(
  layout: RepositoryLayout,
  edit: typeof GridEdit.Type,
  aliases: typeof Aliases.Type = [],
) {
  const keysFor = (key: RepositoryKey) => aliases.find(([current]) => current === key) ?? [key];

  function changeGroups(changes: typeof GroupChanges.Type) {
    const updated = applyGroups(layout, changes);

    if (updated instanceof WriteRejected) {
      return updated;
    }

    const membership = (groups: ReadonlyArray<RepositoryGroup>, key: RepositoryKey) =>
      groups.find((group) => group.repositories.includes(key))?.id ?? null;

    return aliases.reduce((next, keys) => {
      const target = membership(changes.next, keys[0]);

      return membership(changes.expected, keys[0]) === target
        ? next
        : keys.reduce((result, key) => moveToGroup(result, key, target), next);
    }, updated);
  }

  return GridEdit.match(edit, {
    Delete: ({ id }) => {
      const updated = deleteGroup(layout, id);

      return aliases.reduce((next, keys) => {
        const current = keys
          .map((key) => layout.groups.find((group) => group.repositories.includes(key)))
          .find((group) => group !== undefined);

        return current?.id === id
          ? keys.reduce((result, key) => moveToGroup(result, key, null), next)
          : next;
      }, updated);
    },
    Display: ({ groups, sort = layout.sort, groupByOwner = layout.groupByOwner }) => {
      const updated = groups ? changeGroups(groups) : layout;

      return updated instanceof WriteRejected ? updated : { ...updated, sort, groupByOwner };
    },
    Hide: ({ key, hidden }) =>
      keysFor(key).reduce((next, name) => setHidden(next, name, hidden), layout),
    Pin: ({ key, pinned }) =>
      keysFor(key).reduce((next, name) => setPinned(next, name, pinned), layout),
    Move: ({ key, groupId }) =>
      keysFor(key).reduce((next, name) => moveToGroup(next, name, groupId), layout),
    Collapse: ({ id, collapsed }) => setCollapsed(layout, id, collapsed),
    Drop: (target) =>
      keysFor(target.repository.key).reduce(
        (next, key) => dropRepository(next, { ...target.repository, key }, target) ?? next,
        layout,
      ),
    Place: (placement) => placeGroup(layout, placement.groupId, placement),
  });
}

export class EditGrid extends Command.Service<EditGrid>()("web/EditGrid", {
  args: { edit: GridEdit, aliases: Schema.optionalKey(Aliases) },
  success: Schema.Void,
  error: LayoutError,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      RepositoryLayoutService,
      (service) =>
        ({ edit, aliases }) =>
          service.change((layout) => applyGridEdit(layout, edit, aliases)),
    ),
  );
}
