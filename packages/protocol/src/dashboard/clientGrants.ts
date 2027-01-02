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
  containersRead: Schema.optionalKey(Schema.Boolean),
  containerControl: Schema.optionalKey(Schema.Boolean),
  containerCleanup: Schema.optionalKey(Schema.Boolean),
  skillsEdit: Schema.optionalKey(Schema.Boolean),
  settingsWrite: Schema.optionalKey(Schema.Boolean),
  fleetActions: Schema.optionalKey(Schema.Boolean),
  signedIn: Schema.NullOr(Schema.Struct({ through: Schema.String, at: Schema.String })),
  lastUsedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type ClientGrant = typeof ClientGrant.Type;

export const GrantChange = Schema.TaggedUnion({
  IssueGrant: {
    id,
    label: ClientLabel,
    access: ClientGrant.fields.access,
    settingsWrite: ClientGrant.fields.settingsWrite,
    fleetActions: ClientGrant.fields.fleetActions,
    projects: ProjectSelection,
  },
  Update: {
    id,
    revision,
    label: ClientLabel,
    projects: ProjectSelection,
    historyRead: Schema.Boolean,
    containersRead: Schema.optionalKey(Schema.Boolean),
    containerControl: Schema.optionalKey(Schema.Boolean),
    containerCleanup: Schema.optionalKey(Schema.Boolean),
    skillsEdit: Schema.optionalKey(Schema.Boolean),
    settingsWrite: Schema.optionalKey(Schema.Boolean),
    fleetActions: Schema.optionalKey(Schema.Boolean),
  },
  Revoke: { id, revision },
});
export type GrantChange = typeof GrantChange.Type;

export const IssuedGrant = Schema.Struct({
  id,
  token: Schema.RedactedFromValue(Schema.NonEmptyString),
});

export const GrantReceipt = Schema.Struct({ id });
