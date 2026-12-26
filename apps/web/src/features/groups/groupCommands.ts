import { Schema } from "effect";
import { Command } from "effect/ui";

import { SaveState } from "#/ui/SaveState.ts";
import { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";

export const Group = DirectoryGroup;
export type Group = typeof Group.Type;

export class SaveGroup extends Command.Service<SaveGroup>()("web/SaveGroup", {
  args: {
    group: Group,
    expected: Schema.optionalKey(Group),
    membershipChanges: Schema.optionalKey(
      Schema.Array(Schema.Struct({ id: Schema.String, groupId: Schema.NullOr(Schema.String) })),
    ),
    members: Schema.Array(Schema.String),
  },
  success: SaveState,
}) {}

export class DeleteGroup extends Command.Service<DeleteGroup>()("web/DeleteGroup", {
  args: { groupId: Schema.String },
  success: SaveState,
}) {}

export class ArrangeGroups extends Command.Service<ArrangeGroups>()("web/ArrangeGroups", {
  args: { groupIds: Schema.Array(Schema.String) },
  success: SaveState,
}) {}
