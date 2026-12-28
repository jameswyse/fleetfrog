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
  originals: Schema.optionalKey(Fleet.fields.repositories),
  machines: Schema.Array(RepositoryMachine),
});
export type RepositoryFleet = typeof RepositoryFleet.Type;

export function repositoryFleet(fleet: Fleet): RepositoryFleet {
  return { ...fleet, machines: machinesWith(fleet.machines, "repositories") };
}
