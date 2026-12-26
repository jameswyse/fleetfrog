import { Command, Component } from "effect/ui";

import { writeProblem, type HubRequestError } from "#/rpc/Hub.ts";
import { notice } from "#/ui/notice.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { SaveMachine } from "./SaveMachine.ts";

export const machineMove = notice("machine-move");

export const moveMachine = <M>(
  machine: Machine,
  groupId: string | null,
  onFailure: (error: HubRequestError) => M,
) =>
  SaveMachine.make({
    machineId: machine.id,
    change: { _tag: "Group", groupId: groupId === null ? null : MachineGroupId.make(groupId) },
  }).pipe(Command.match({ onSuccess: () => Component.noop, onFailure }));

export const unfinishedMove = (machine: Machine, error: HubRequestError) =>
  machineMove.unfinished(`move ${machineLabel(machine)}`, writeProblem(error));
