import { Schema } from "effect";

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

export const maximumGroupNameLength = 60;

export const GroupName = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maximumGroupNameLength),
);
