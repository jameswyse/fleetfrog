import { FolderInput } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { ungrouped } from "../overview/overviewSections.ts";
import { groupIcon } from "./groupIcon.ts";

import type { Html } from "effect/ui/html";

import type { MenuChoices } from "#/ui/ContextMenu.ts";

import type { Group } from "./groupCommands.ts";

export function moveToGroup<M, Id extends string>(
  h: Html.H<M>,
  options: {
    readonly groups: ReadonlyArray<
      { readonly id: Id; readonly name: string } & Partial<Pick<Group, "icon" | "color">>
    >;
    readonly groupId: Id | null;
    readonly onMove: (groupId: Id | null) => M;
  },
): ReadonlyArray<MenuChoices<M>> {
  const { groups, groupId, onMove } = options;

  if (groups.length === 0) {
    return [];
  }

  return [
    {
      kind: "choices",
      label: "Move to group",
      icon: Icon(h, FolderInput),
      choices: [
        ...groups.map((group) => ({
          value: group.id,
          label: group.name,
          icon: h.span
            .attr("data-color", group.color ?? "none")
            .children(groupIcon(h, { id: group.id, icon: group.icon ?? null }, "size-4")),
          chosen: group.id === groupId,
          onPick: onMove(group.id),
        })),
        {
          value: ungrouped,
          label: "No group",
          icon: null,
          chosen: groupId === null,
          onPick: onMove(null),
        },
      ],
    },
  ];
}
