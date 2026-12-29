import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { DiskFigure } from "@fleetfrog/protocol/domain/disk";
import { CollectionChange, collectionTargets } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { SshName } from "@fleetfrog/protocol/domain/sshName";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const MachineChange = Schema.TaggedUnion({
  Name: { customName: Schema.NullOr(Schema.String) },
  SshName: { sshName: Schema.NullOr(SshName) },
  FleetStats: { includeInFleetStats: Schema.Boolean },
  Group: { groupId: Schema.NullOr(MachineGroupId) },
  Purpose: { purpose: Schema.NullOr(MachinePurpose) },
  Disk: { figure: DiskFigure },
  Collection: CollectionChange.fields,
});
export type MachineChange = typeof MachineChange.Type;

export const patchMachine = (machineId: MachineId, change: (machine: Machine) => Machine) =>
  patchFleet((fleet) => ({
    ...fleet,
    machines: fleet.machines.map((machine) =>
      machine.id === machineId ? change(machine) : machine,
    ),
  }));

const apply = (change: MachineChange) => (machine: Machine) =>
  MachineChange.match(change, {
    Name: ({ customName }) => ({ ...machine, customName }),
    SshName: ({ sshName }) => ({ ...machine, sshName }),
    FleetStats: ({ includeInFleetStats }) => ({ ...machine, includeInFleetStats }),
    Group: ({ groupId }) => ({ ...machine, groupId }),
    Purpose: ({ purpose }) => ({ ...machine, purpose }),
    Disk: ({ figure }) => ({ ...machine, diskFigure: figure }),
    Collection: (update) => {
      const targets = collectionTargets(
        machine,
        update,
        machine.connection._tag === "Online" ? machine.connection.capabilities : undefined,
      );

      return {
        ...machine,
        sessionCollection: machine.sessionCollection.map((collection) =>
          targets.includes(collection) ? { ...collection, enabled: update.enabled } : collection,
        ),
      };
    },
  });

const send = (client: DashboardClient, machineId: MachineId, change: MachineChange) =>
  MachineChange.match(change, {
    Name: ({ customName }) => client.RenameMachine({ machineId, customName }),
    SshName: ({ sshName }) => client.SetMachineSshName({ machineId, sshName }),
    FleetStats: ({ includeInFleetStats }) =>
      client.SetMachineFleetStats({ machineId, includeInFleetStats }),
    Group: ({ groupId }) => client.SetMachineGroup({ machineId, groupId }),
    Purpose: ({ purpose }) => client.SetMachinePurpose({ machineId, purpose }),
    Disk: ({ figure }) => client.SetMachineDiskFigure({ machineId, figure }),
    Collection: ({ tool, enabled }) => client.SetSessionCollection({ machineId, tool, enabled }),
  });

export class SaveMachine extends Command.Service<SaveMachine>()("web/SaveMachine", {
  args: { machineId: MachineId, change: MachineChange },
  success: Schema.Void,
  error: HubRequestError,
  optimistic: ({ machineId, change }) => [patchMachine(machineId, apply(change))],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, change }) =>
          hub.write((client) => send(client, machineId, change)),
    ),
  );
}
