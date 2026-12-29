import { Schema } from "effect";

import { Tier } from "./action.ts";

export const AgentPermission = Schema.Literals(
  Tier.literals.filter((tier) => tier !== "management"),
);
export type AgentPermission = typeof AgentPermission.Type;

export const AgentFolders = Schema.Struct({
  excluded: Schema.Array(Schema.String),
  send: Schema.Array(Schema.String),
  receive: Schema.Array(Schema.String),
});
export type AgentFolders = typeof AgentFolders.Type;

export const AgentSetting = Schema.TaggedUnion({
  Permission: { tier: AgentPermission, allow: Schema.Boolean },
  Exclude: { path: Schema.NonEmptyString },
  Include: { path: Schema.NonEmptyString },
  RemoveTransferFolder: { path: Schema.NonEmptyString, receive: Schema.Boolean },
});
export type AgentSetting = typeof AgentSetting.Type;
export const AgentOperation = Schema.Union([AgentSetting, Schema.TaggedStruct("Folders", {})]);
export type AgentOperation = typeof AgentOperation.Type;

export const AgentSettingsResult = Schema.Struct({
  problem: Schema.NullOr(Schema.String),
  folders: Schema.NullOr(AgentFolders),
});
export type AgentSettingsResult = typeof AgentSettingsResult.Type;
