import { DateTime, Schema, Struct } from "effect";

import type { TrashedCheckout } from "./trash.ts";

export const trashDays = [7, 30, 90] as const;
export type TrashDays = (typeof trashDays)[number];

export const AutomationSettings = Schema.Struct({
  updateAgents: Schema.Boolean,
  emptyTrashDays: Schema.NullOr(Schema.Literals(trashDays)),
});
export type AutomationSettings = typeof AutomationSettings.Type;

export const AutomationPatch = AutomationSettings.mapFields(Struct.map(Schema.optionalKey)).check(
  Schema.isMinProperties(1),
);
export type AutomationPatch = typeof AutomationPatch.Type;

export const defaultAutomationSettings: AutomationSettings = {
  updateAgents: false,
  emptyTrashDays: null,
};

export function trashKeptUntil(
  { trashedAt }: Pick<TrashedCheckout, "trashedAt">,
  { emptyTrashDays }: Pick<AutomationSettings, "emptyTrashDays">,
): DateTime.Utc | null {
  return emptyTrashDays === null ? null : DateTime.add(trashedAt, { days: emptyTrashDays });
}
