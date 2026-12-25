import { Schema, Struct } from "effect";

export const AutomationSettings = Schema.Struct({
  updateAgents: Schema.Boolean,
});
export type AutomationSettings = typeof AutomationSettings.Type;

export const AutomationPatch = AutomationSettings.mapFields(Struct.map(Schema.optionalKey)).check(
  Schema.isMinProperties(1),
);
export type AutomationPatch = typeof AutomationPatch.Type;

export const defaultAutomationSettings: AutomationSettings = { updateAgents: false };
