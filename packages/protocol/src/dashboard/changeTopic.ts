import { Context, Schema } from "effect";

export const ChangeTopic = Schema.Literals([
  "clients",
  "preferences",
  "limits",
  "librarySettings",
  "repositoryLayout",
  "saves",
  "sessions",
]);
export type ChangeTopic = typeof ChangeTopic.Type;

export const Changes = Context.Reference<ReadonlyArray<ChangeTopic>>("fleetfrog/Changes", {
  defaultValue: () => [],
});
