import { Command } from "effect/ui";

import { notice } from "#/ui/notice.ts";

import { ArrangeGroups, type Group } from "./groupCommands.ts";

import type { SaveState } from "#/ui/SaveState.ts";

function movedTo(groups: ReadonlyArray<Group>, groupId: string, target: string) {
  const ids = groups.map(({ id }) => id);
  const place = ids.indexOf(target);

  return place === -1 || !ids.includes(groupId)
    ? null
    : ids.filter((id) => id !== groupId).toSpliced(place, 0, groupId);
}

const order = notice("group-order");

export const orderNotice = (state: SaveState) =>
  state._tag === "Failed" ? order.failed(state.message) : order.cleared;

export function arrangeGroups<M>(
  groups: ReadonlyArray<Group>,
  { groupId, target }: { readonly groupId: string; readonly target: string },
  finished: (result: { readonly state: SaveState }) => M,
) {
  const groupIds = movedTo(groups, groupId, target);

  return groupIds === null
    ? []
    : [Command.map(ArrangeGroups.make({ groupIds }), (state) => finished({ state }))];
}
