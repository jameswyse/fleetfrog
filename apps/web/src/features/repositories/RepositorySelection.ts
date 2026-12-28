import { Schema } from "effect";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

export const RepositorySelection = Schema.Struct({
  repository: RepositoryKey,
  machine: Schema.NullOr(MachineId),
  path: Schema.optionalKey(Schema.String),
});
export type RepositorySelection = typeof RepositorySelection.Type;

export function selectionKey(selection: RepositorySelection) {
  return `${selection.repository}|${selection.machine ?? ""}`;
}
