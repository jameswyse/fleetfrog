import { Schema } from "effect";

export const fleetCommands = [
  "fetch",
  "pull",
  "fast-forward",
  "clone",
  "switch",
  "stash",
  "discard",
  "rescan",
  "inspect",
  "disk-use",
  "clear-build-files",
  "update-agent",
  "folders",
  "archive",
  "unarchive",
  "share-archive",
  "restore-archive",
  "trash",
  "delete-copy",
  "delete-branches",
  "drop-stashes",
  "remove-worktree",
  "restore",
  "empty-trash",
  "forget",
  "remove-machine",
] as const;

export const deletionAreas = [
  "library-item",
  "delete-project",
  "delete-record",
  "library-version",
  "delete-session",
] as const;

export const requestsArea = "requests";

export const fleetAreas = [
  ...fleetCommands,
  "live",
  "hour",
  "day",
  "week",
  "disks",
  "activity",
  "batch",
  "inspection",
  "inspection-files",
  "disk-use-copies",
] as const;

export const ActionsQuery = Schema.Struct({
  area: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.String),
  cleanOnly: Schema.optionalKey(Schema.Boolean),
});

export const ActionRequest = Schema.Struct({
  action: Schema.String,
  revision: Schema.String,
  input: Schema.Record(Schema.String, Schema.Unknown),
});

export const ActionsPage = Schema.Struct({
  areas: Schema.Array(Schema.String),
  fileTransfers: Schema.optionalKey(Schema.Boolean),
  revision: Schema.optionalKey(Schema.String),
  current: Schema.optionalKey(Schema.Unknown),
  inputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  help: Schema.optionalKey(Schema.String),
});

export class ActionChanged extends Schema.TaggedError<
  ActionChanged,
  { readonly brand: unique symbol }
>()("ActionChanged", {}) {}
export class InvalidAction extends Schema.TaggedError<
  InvalidAction,
  { readonly brand: unique symbol }
>()("InvalidAction", {
  reason: Schema.String,
  unavailable: Schema.optionalKey(Schema.Literal(true)),
}) {}
