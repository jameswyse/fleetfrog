import type { MachineTab } from "#/app/routes.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const machineTabs = [
  { tab: undefined, label: "Overview" },
  { tab: "repos", label: "Repos" },
  { tab: "settings", label: "Settings" },
] as const satisfies ReadonlyArray<{ tab: MachineTab | undefined; label: string }>;

export function shownTab({ features }: Machine, requested: MachineTab | undefined) {
  return requested === "repos" && !features.repositories ? undefined : requested;
}
