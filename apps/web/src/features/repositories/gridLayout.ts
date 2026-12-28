import { Data, Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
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

  return { arrangement, pinnable, landing };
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

export class EditGrid extends Command.Service<EditGrid>()("web/EditGrid", {
  args: { edit: GridEdit },
  success: Schema.Void,
  error: LayoutError,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      RepositoryLayoutService,
      (service) =>
        ({ edit }) =>
          service.change((layout) =>
            GridEdit.match(edit, {
              Delete: ({ id }) => deleteGroup(layout, id),
              Display: ({ groups, sort = layout.sort, groupByOwner = layout.groupByOwner }) => {
                const updated = { ...layout, sort, groupByOwner };

                return groups ? applyGroups(updated, groups) : updated;
              },
              Hide: ({ key, hidden }) => setHidden(layout, key, hidden),
              Pin: ({ key, pinned }) => setPinned(layout, key, pinned),
              Move: ({ key, groupId }) => moveToGroup(layout, key, groupId),
              Collapse: ({ id, collapsed }) => setCollapsed(layout, id, collapsed),
              Drop: (target) => dropRepository(layout, target.repository, target) ?? layout,
              Place: (placement) => placeGroup(layout, placement.groupId, placement),
            }),
          ),
    ),
  );
}
