import { Schema } from "effect";

import { GroupColor, GroupName } from "../domain/group.ts";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const DirectoryIcon = Schema.NullOr(
  Schema.Union([
    Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,64}$/u)),
    Schema.String.check(
      Schema.isMaxLength(32768),
      Schema.isPattern(
        /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABA[A-Za-z0-9+/]+={0,2}$/u,
      ),
    ),
  ]),
);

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
