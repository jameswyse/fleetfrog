import { Schema } from "effect";
import { Command } from "effect/ui";

import { SaveState } from "#/ui/SaveState.ts";
import { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";

export const Group = DirectoryGroup;
export type Group = typeof Group.Type;

export const GroupSet = Schema.Struct({
  groups: Schema.Array(Group),
  members: Schema.Record(Schema.String, Schema.String),
  sandboxesBefore: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type GroupSet = typeof GroupSet.Type;

export class SaveGroups extends Command.Service<SaveGroups>()("web/SaveGroups", {
  args: { expected: GroupSet, next: GroupSet, revision: Schema.Int },
  success: SaveState,
}) {}

export class ArrangeGroups extends Command.Service<ArrangeGroups>()("web/ArrangeGroups", {
  args: { groupIds: Schema.Array(Schema.String) },
  success: SaveState,
}) {}
