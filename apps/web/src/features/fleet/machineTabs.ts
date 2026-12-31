import { supports } from "@fleetfrog/protocol/domain/agentFeature";

import type { MachineTab } from "#/app/routes.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const machineTabs = [
  { tab: undefined, label: "Overview" },
  { tab: "repos", label: "Repos" },
  { tab: "disk", label: "Disk" },
  { tab: "files", label: "Files" },
  { tab: "settings", label: "Settings" },
] as const satisfies ReadonlyArray<{ tab: MachineTab | undefined; label: string }>;

const measuresDisk = (machine: Machine) =>
  supports(machine, "disk-use") &&
  (machine.connection._tag === "Offline" ||
    machine.connection.capabilities.measuresDiskUse === true);

export const allows = (machine: Machine, tier: "send" | "receive") =>
  machine.connection._tag === "Online" &&
  machine.connection.capabilities.policyReadable &&
  machine.connection.capabilities.allowedTiers.includes(tier);

export function shownTab(machine: Machine, requested: MachineTab | undefined) {
  const hidden =
    (requested === "files" && !allows(machine, "send") && !allows(machine, "receive")) ||
    (requested === "repos" && !machine.features.repositories) ||
    (requested === "disk" && !measuresDisk(machine));

  return hidden ? undefined : requested;
}
