import { DateTime, Schema, Struct } from "effect";

import type { MachineFeatures } from "./machineFeature.ts";
import type { RecordedTrashedCheckout } from "./trash.ts";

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
  { trashedAt, firstSeenAt }: Pick<RecordedTrashedCheckout, "trashedAt" | "firstSeenAt">,
  { features }: { readonly features: MachineFeatures },
  { emptyTrashDays }: Pick<AutomationSettings, "emptyTrashDays">,
): DateTime.Utc | null {
  return emptyTrashDays === null || !features.repositories
    ? null
    : DateTime.add(DateTime.max(trashedAt, firstSeenAt), { days: emptyTrashDays });
}
