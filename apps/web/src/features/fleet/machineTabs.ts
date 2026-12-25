import type { MachineTab } from "#/app/routes.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const machineTabs = [
  { tab: undefined, label: "Overview" },
  { tab: "repos", label: "Repos" },
  { tab: "disk", label: "Disk" },
  { tab: "settings", label: "Settings" },
] as const satisfies ReadonlyArray<{ tab: MachineTab | undefined; label: string }>;

const measuresDisk = ({ connection }: Machine) =>
  connection._tag === "Offline" || connection.capabilities.measuresDiskUse === true;

export function shownTab(machine: Machine, requested: MachineTab | undefined) {
  const hidden =
    (requested === "repos" && !machine.features.repositories) ||
    (requested === "disk" && !measuresDisk(machine));

  return hidden ? undefined : requested;
}
