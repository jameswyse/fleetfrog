import { Schema } from "effect";

import { Id } from "../projects/projectFields.ts";

export const pageStorageLimit = 32 * 1024;
export const PageEntries = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));
export type PageEntries = typeof PageEntries.Type;

const field = Schema.String.check(
  Schema.isMaxLength(pageStorageLimit),
  Schema.makeFilter((value) => value.isWellFormed()),
);

export const PageChange = Schema.TaggedUnion({
  Set: { key: field, value: field },
  Remove: { key: field },
  Clear: {},
});
export type PageChange = typeof PageChange.Type;

export const SavePageStorage = Schema.Struct({
  item: Id,
  change: PageChange,
  expectedRevision: Schema.optionalKey(Schema.Int),
});

export const OpenPageStorage = Schema.Struct({
  type: Schema.Literal("fleetfrog-page-storage"),
  revision: Schema.Int,
  item: Id,
});

export const PageStorageMessage = Schema.Union([PageChange, Schema.TaggedStruct("Full", {})]);
