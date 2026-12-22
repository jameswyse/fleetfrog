import { Effect, Layer, Semaphore } from "effect";

import { Hub } from "#/rpc/Hub.ts";
import { machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroup, MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { ArrangeGroups, DeleteGroup, SaveGroup } from "../groups/groupCommands.ts";
import { save } from "../settings/SaveState.ts";

import type { GroupMember } from "../groups/groupMembers.ts";

export const groupedMachines = ({ machines }: Fleet): ReadonlyArray<GroupMember> =>
  machines.map((machine) => ({
    id: machine.id,
    name: machineLabel(machine),
    groupId: machine.groupId,
    art: { _tag: "Machine", machine },
  }));

export const machineGroupCommands = Layer.mergeAll(
  SaveGroup.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ group: { id, ...group }, members }) =>
          save(
            hub.write((client) =>
              client.SaveMachineGroup({
                group: MachineGroup.make({ id: MachineGroupId.make(id), ...group }),
                machines: members.map((member) => MachineId.make(member)),
              }),
            ),
          ),
    ),
  ),
  DeleteGroup.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ groupId }) =>
          save(
            hub.write((client) =>
              client.DeleteMachineGroup({ groupId: MachineGroupId.make(groupId) }),
            ),
          ),
    ),
  ),
  ArrangeGroups.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const lock = yield* Semaphore.make(1);

      return ({ groupIds }) =>
        save(
          hub.write((client) =>
            client
              .ArrangeMachineGroups({ groupIds: groupIds.map((id) => MachineGroupId.make(id)) })
              .pipe(lock.withPermits(1)),
          ),
        );
    }),
  ),
);
