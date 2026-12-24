import { Schema } from "effect";

import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineFeatures, machinesWith } from "@fleetfrog/protocol/domain/machineFeature";

const RepositoryMachine = Schema.Struct({
  ...Machine.fields,
  features: Schema.Struct({ ...MachineFeatures.fields, repositories: Schema.Literal(true) }),
});
export type RepositoryMachine = typeof RepositoryMachine.Type;

export const RepositoryFleet = Schema.Struct({
  ...Fleet.fields,
  machines: Schema.Array(RepositoryMachine),
});
export type RepositoryFleet = typeof RepositoryFleet.Type;

const narrowed = new WeakMap<Fleet, RepositoryFleet>();

export function repositoryFleet(fleet: Fleet): RepositoryFleet {
  const existing = narrowed.get(fleet);

  if (existing !== undefined) {
    return existing;
  }

  const created = { ...fleet, machines: machinesWith(fleet.machines, "repositories") };

  narrowed.set(fleet, created);

  return created;
}
