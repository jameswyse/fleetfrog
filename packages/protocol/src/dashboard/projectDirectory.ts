import { Schema } from "effect";

import { GroupColor, GroupName } from "../domain/group.ts";
import { SavedIcon } from "../domain/savedIcon.ts";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const DirectoryIcon = SavedIcon;

export const DirectoryGroup = Schema.Struct({
  id,
  name: GroupName,
  color: Schema.NullOr(GroupColor),
  icon: DirectoryIcon,
});
export type DirectoryGroup = typeof DirectoryGroup.Type;

export const ProjectAppearance = Schema.Struct({
  groupId: Schema.NullOr(id),
  icon: DirectoryIcon,
  revision,
});
export type ProjectAppearance = typeof ProjectAppearance.Type;

const appearance = { projectId: id, ...ProjectAppearance.fields };

export const ProjectDirectory = Schema.Struct({
  revision,
  groups: Schema.Array(DirectoryGroup),
  appearances: Schema.Array(Schema.Struct(appearance)),
});
export type ProjectDirectory = typeof ProjectDirectory.Type;

export const DirectoryChange = Schema.TaggedUnion({
  SaveGroups: {
    revision,
    groups: Schema.Array(DirectoryGroup),
    members: Schema.Record(id, Schema.NullOr(id)),
  },
  SaveGroup: { group: DirectoryGroup, projects: Schema.Array(id) },
  ArrangeGroups: { groupIds: Schema.Array(id) },
  DeleteGroup: { groupId: id },
  SetAppearance: appearance,
});
export type DirectoryChange = typeof DirectoryChange.Type;

export const DirectoryReceipt = Schema.Struct({ revision });
