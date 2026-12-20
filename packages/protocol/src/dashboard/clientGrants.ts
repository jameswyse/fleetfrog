import { Schema } from "effect";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
const revision = Schema.Int.check(Schema.isGreaterThan(0));

export const ClientLabel = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/^[^\p{Cc}]+$/u),
  Schema.makeFilter((value) => value.isWellFormed()),
);

export const ProjectSelection = Schema.Union([
  Schema.Literal("all"),
  Schema.NonEmptyArray(id).check(Schema.isUnique()),
]);
export type ProjectSelection = typeof ProjectSelection.Type;

export const ClientGrant = Schema.Struct({
  id,
  revision,
  label: Schema.NullOr(ClientLabel),
  access: Schema.Literals(["read", "edit"]),
  projects: ProjectSelection,
  historyRead: Schema.Boolean,
});
export type ClientGrant = typeof ClientGrant.Type;

export const GrantChange = Schema.TaggedUnion({
  IssueReader: { id, label: ClientLabel, projects: ProjectSelection },
  Update: {
    id,
    revision,
    label: ClientLabel,
    projects: ProjectSelection,
    historyRead: Schema.Boolean,
  },
  Revoke: { id, revision },
});
export type GrantChange = typeof GrantChange.Type;

export const GrantRequest = Schema.Union([
  Schema.Struct({ access: ClientGrant.fields.access }),
  Schema.Struct({ revoke: id }),
  Schema.Struct({ list: Schema.Literal(true) }),
  Schema.TaggedStruct("List", {}),
  GrantChange,
]);
export type GrantRequest = typeof GrantRequest.Type;

export const IssuedGrant = Schema.Struct({
  id,
  token: Schema.RedactedFromValue(Schema.NonEmptyString),
});

export const GrantReceipt = Schema.Struct({ id });
