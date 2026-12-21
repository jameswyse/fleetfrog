import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Fleet, type Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey, RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  RepositoryGroup,
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { repositoryMatches } from "../projects/checkoutSummary.ts";
import {
  deleteGroup,
  dropRepository,
  placeGroup,
  setCollapsed,
  setPinned,
} from "../projects/layoutChanges.ts";
import { arrangeProjects } from "../projects/projectLayout.ts";
import { RepositoryLayoutService } from "../projects/RepositoryLayoutService.ts";

import type { ArrangedSection } from "../projects/projectLayout.ts";

export const Filter = Schema.Literals(["all", "changes", "out-of-sync"]);

export const GridOptions = Schema.Struct({
  fleet: Fleet,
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

  const arrangement = arrangeProjects({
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

export class EditGrid extends Command.Service<EditGrid>()("web/EditGrid", {
  args: { edit: GridEdit },
  success: Schema.Void,
  error: Schema.String,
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
