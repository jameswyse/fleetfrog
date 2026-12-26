import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

export const MachineRequest = UiSchema.TaggedEnum({
  RequestedRescan: { machineId: MachineId },
  CopiedSshCommand: { command: Schema.String },
  RequestedRemoval: { machine: Machine },
});
export type MachineRequest = typeof MachineRequest.Type;
