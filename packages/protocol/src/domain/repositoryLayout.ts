import { Schema } from "effect";

import { Count } from "./count.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

const maximumRepositoryGroups = 100;
const maximumGroupedRepositories = 1000;

export const RepositoryGroupId = Schema.String.pipe(
  Schema.check(Schema.isUUID()),
  Schema.brand("RepositoryGroupId"),
);
export type RepositoryGroupId = typeof RepositoryGroupId.Type;

export const maximumRepositoryGroupNameLength = 60;

const RepositoryGroupName = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maximumRepositoryGroupNameLength),
);

const RepositoryKeys = Schema.Array(RepositoryKey).check(
  Schema.isMaxLength(maximumGroupedRepositories),
);

export const RepositoryGroup = Schema.Struct({
  id: RepositoryGroupId,
  name: RepositoryGroupName,
  repositories: RepositoryKeys,
});
export type RepositoryGroup = typeof RepositoryGroup.Type;

export const RepositorySort = Schema.Literals(["name", "updated", "attention"]);
export type RepositorySort = typeof RepositorySort.Type;

export const RepositoryLayout = Schema.Struct({
  sort: RepositorySort,
  groupByOwner: Schema.Boolean,
  pinned: RepositoryKeys,
  hidden: Schema.optionalKey(RepositoryKeys),
  groups: Schema.Array(RepositoryGroup).check(Schema.isMaxLength(maximumRepositoryGroups)),
  collapsed: Schema.Array(Schema.String.check(Schema.isMaxLength(2048))).check(
    Schema.isMaxLength(maximumGroupedRepositories),
  ),
});
export type RepositoryLayout = typeof RepositoryLayout.Type;

export const defaultRepositoryLayout: RepositoryLayout = {
  sort: "name",
  groupByOwner: false,
  pinned: [],
  groups: [],
  collapsed: [],
};

export const SavedRepositoryLayout = Schema.Struct({ layout: RepositoryLayout, revision: Count });
export type SavedRepositoryLayout = typeof SavedRepositoryLayout.Type;

export const unsavedRepositoryLayout: SavedRepositoryLayout = {
  layout: defaultRepositoryLayout,
  revision: 0,
};
