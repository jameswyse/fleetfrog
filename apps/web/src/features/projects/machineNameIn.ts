import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { Snapshot } from "./directoryModel.ts";

export function machineNameIn(
  { snapshot, fleet }: { readonly snapshot: Snapshot | null; readonly fleet: Fleet | null },
  id: string | null,
) {
  const machine = fleet?.machines.find((other) => other.id === id);
  const saved = snapshot?.machines.find(({ machineId }) => machineId === id);

  return saved?.label ?? (machine ? machineLabel(machine) : "Unknown machine");
}
