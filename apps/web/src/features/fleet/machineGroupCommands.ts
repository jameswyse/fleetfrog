import { Effect, Layer, Schema, Semaphore } from "effect";

import { Hub } from "#/rpc/Hub.ts";
import { save } from "#/ui/SaveState.ts";
import { MachineGroups } from "@fleetfrog/protocol/dashboard/rpcs";
import { machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import { ArrangeGroups, SaveGroups, type GroupSet } from "../groups/groupCommands.ts";
import { splitArrangement } from "./sandboxGroup.ts";

import type { GroupMember } from "../groups/groupMembers.ts";

export const groupedMachines = ({ machines }: Fleet): ReadonlyArray<GroupMember> =>
  machines.map((machine) => ({
    id: machine.id,
    name: machineLabel(machine),
    groupId: machine.groupId,
    art: { _tag: "Machine", machine },
  }));

const machineGroups = Schema.decodeUnknownSync(MachineGroups);

export const machineGroupCommands = Layer.mergeAll(
  SaveGroups.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ expected, next }) =>
          save(
            hub.write((client) =>
              client.SaveMachineGroups(
                {
                  expected: machineGroups(expected),
                  next: machineGroups(next),
                },
                { headers: { [iconHeader]: iconVersion } },
              ),
            ),
          ),
    ),
  ),
  ArrangeGroups.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const lock = yield* Semaphore.make(1);

      return ({ groupIds }) => {
        const { machineGroupIds, sandboxes } = splitArrangement(groupIds);

        return save(
          hub.write((client) =>
            Effect.gen(function* () {
              yield* client.ArrangeMachineGroups({
                groupIds: machineGroupIds.map((id) => MachineGroupId.make(id)),
              });

              if (sandboxes !== null) {
                const { before } = sandboxes;
                yield* client.PlaceSandboxes({
                  before: before === null ? null : MachineGroupId.make(before),
                });
              }
            }).pipe(lock.withPermits(1)),
          ),
        );
      };
    }),
  ),
);

export function previewFleet(fleet: Fleet, draft: GroupSet | undefined): Fleet {
  if (!draft) {
    return fleet;
  }

  const { groups, members } = machineGroups(draft);

  return {
    ...fleet,
    groups,
    machines: fleet.machines.map((machine) => ({
      ...machine,
      groupId: members[machine.id] ?? null,
    })),
  };
}
