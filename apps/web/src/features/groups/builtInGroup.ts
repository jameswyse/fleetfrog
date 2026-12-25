import { Schema } from "effect";

import { Group } from "./groupCommands.ts";

export const BuiltInGroup = Schema.Struct({
  group: Group,
  before: Schema.NullOr(Group.fields.id),
  count: Schema.String,
  source: Schema.String,
});
export type BuiltInGroup = typeof BuiltInGroup.Type;

export function withBuiltInGroup(
  groups: ReadonlyArray<Group>,
  { group, before }: Pick<BuiltInGroup, "group" | "before">,
) {
  const index = groups.findIndex(({ id }) => id === before);

  return groups.toSpliced(index === -1 ? groups.length : index, 0, group);
}
