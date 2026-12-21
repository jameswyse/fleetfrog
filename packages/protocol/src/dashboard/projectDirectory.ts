import { Schema } from "effect";

import { ProjectGroupName } from "../domain/projectLayout.ts";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const groupColors = [
  "rose",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const;

export const GroupColor = Schema.Literals(groupColors);
export type GroupColor = typeof GroupColor.Type;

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

const group = {
  name: ProjectGroupName,
  color: Schema.NullOr(GroupColor),
  icon: DirectoryIcon,
};

const appearance = { projectId: id, groupId: Schema.NullOr(id), icon: DirectoryIcon, revision };
export const DirectoryGroup = Schema.Struct({ id, ...group, revision });
export type DirectoryGroup = typeof DirectoryGroup.Type;

export const ProjectDirectory = Schema.Struct({
  revision,
  groups: Schema.Array(DirectoryGroup),
  appearances: Schema.Array(Schema.Struct(appearance)),
});
export type ProjectDirectory = typeof ProjectDirectory.Type;

export const DirectoryChange = Schema.TaggedUnion({
  CreateGroup: group,
  EditGroup: { id, ...group, revision },
  DeleteGroup: { id, revision, directoryRevision: revision },
  SetAppearance: appearance,
});
export type DirectoryChange = typeof DirectoryChange.Type;
export const DirectoryRead = Schema.Struct({ since: Schema.NullOr(revision) });
export const DirectoryReceipt = Schema.Struct({ revision });
