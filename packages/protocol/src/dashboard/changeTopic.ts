import { Context, Schema } from "effect";

export const ChangeTopic = Schema.Literals(["clients", "limits", "saves", "sessions", "usage"]);
export type ChangeTopic = typeof ChangeTopic.Type;

export const Changes = Context.Reference<ReadonlyArray<ChangeTopic>>("fleetfrog/Changes", {
  defaultValue: () => [],
});
