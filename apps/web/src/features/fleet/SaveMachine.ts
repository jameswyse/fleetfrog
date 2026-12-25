import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { DiskFigure } from "@fleetfrog/protocol/domain/disk";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineFeature, MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const MachineChange = Schema.TaggedUnion({
  Name: { customName: Schema.NullOr(Schema.String) },
  Group: { groupId: Schema.NullOr(MachineGroupId) },
  Purpose: { purpose: Schema.NullOr(MachinePurpose) },
  Disk: { figure: DiskFigure },
  Feature: { feature: MachineFeature, enabled: Schema.Boolean },
  Collection: { tool: HistoryTool, enabled: Schema.Boolean },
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
    Group: ({ groupId }) => ({ ...machine, groupId }),
    Purpose: ({ purpose }) => ({ ...machine, purpose }),
    Disk: ({ figure }) => ({ ...machine, diskFigure: figure }),
    Feature: ({ feature, enabled }) => ({
      ...machine,
      features: { ...machine.features, [feature]: enabled },
    }),
    Collection: ({ tool, enabled }) => ({
      ...machine,
      sessionCollection: machine.sessionCollection.map((collection) =>
        collection.tool === tool ? { ...collection, enabled } : collection,
      ),
    }),
  });

const send = (client: DashboardClient, machineId: MachineId, change: MachineChange) =>
  MachineChange.match(change, {
    Name: ({ customName }) => client.RenameMachine({ machineId, customName }),
    Group: ({ groupId }) => client.SetMachineGroup({ machineId, groupId }),
    Purpose: ({ purpose }) => client.SetMachinePurpose({ machineId, purpose }),
    Disk: ({ figure }) => client.SetMachineDiskFigure({ machineId, figure }),
    Feature: ({ feature, enabled }) => client.SetMachineFeature({ machineId, feature, enabled }),
    Collection: ({ tool, enabled }) => client.SetSessionCollection({ machineId, tool, enabled }),
  });

export class SaveMachine extends Command.Service<SaveMachine>()("web/SaveMachine", {
  args: { machineId: MachineId, change: MachineChange },
  success: Schema.Void,
  error: HubRequestError,
  mode: "queue",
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
