import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { RepositoryKey, RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  RepositoryGroup,
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import {
  deleteGroup,
  dropRepository,
  placeGroup,
  setCollapsed,
  setPinned,
} from "./layoutChanges.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { arrangeRepositories } from "./repositoryLayout.ts";
import { RepositoryLayoutService } from "./RepositoryLayoutService.ts";

import type { WriteProblem } from "#/rpc/lateFailures.ts";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { ArrangedSection } from "./repositoryLayout.ts";

export const Filter = Schema.Literals(["all", "changes", "out-of-sync"]);

export const GridOptions = Schema.Struct({
  fleet: RepositoryFleet,
  layout: RepositoryLayout,
  live: Schema.Boolean,
  filter: Filter,
  query: Schema.String,
});

export const Dragged = Schema.TaggedUnion({
  Repository: { key: RepositoryKey },
  Group: { groupId: RepositoryGroupId },
});

export function gridLayout(
  { fleet, layout, filter, query }: typeof GridOptions.Type,
  dragged: typeof Dragged.Type | null,
) {
  const searching = query.trim() !== "";

  const dragging =
    dragged?._tag === "Repository"
      ? fleet.repositories.find(({ key }) => key === dragged.key)
      : undefined;

  const arrangement = arrangeRepositories({
    repositories: fleet.repositories,
    layout,
    matches: (repository) => repositoryMatches({ repository, filter, query }),
    filtering: searching || filter !== "all",
    searching,
    dragging: dragging ?? null,
  });

  return { arrangement, dragging };
}

export const GridEdit = Schema.TaggedUnion({
  Delete: { id: RepositoryGroupId },
  Sort: { sort: RepositorySort },
  GroupByOwner: { groupByOwner: Schema.Boolean },
  Pin: { key: RepositoryKey, pinned: Schema.Boolean },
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

export function dropEdit(
  layout: RepositoryLayout,
  dragged: typeof Dragged.Type | null,
  dragging: Repository | undefined,
  target: ArrangedSection,
): typeof GridEdit.Type | null {
  const { id, section } = target;

  if (dragging !== undefined && dropRepository(layout, dragging, target) !== null) {
    return {
      _tag: "Drop",
      repository: { key: dragging.key, identity: dragging.identity },
      id,
      section,
    };
  }

  if (
    dragged?._tag !== "Group" ||
    section._tag !== "Group" ||
    dragged.groupId === section.group.id
  ) {
    return null;
  }

  const ids = layout.groups.map((group) => group.id);
  const side = ids.indexOf(dragged.groupId) < ids.indexOf(section.group.id) ? "After" : "Before";

  return { _tag: "Place", groupId: dragged.groupId, targetId: section.group.id, side };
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
              Sort: ({ sort }) => ({ ...layout, sort }),
              GroupByOwner: ({ groupByOwner }) => ({ ...layout, groupByOwner }),
              Pin: ({ key, pinned }) => setPinned(layout, key, pinned),
              Collapse: ({ id, collapsed }) => setCollapsed(layout, id, collapsed),
              Drop: (target) => dropRepository(layout, target.repository, target) ?? layout,
              Place: (placement) => placeGroup(layout, placement.groupId, placement),
            }),
          ),
    ),
  );
}
