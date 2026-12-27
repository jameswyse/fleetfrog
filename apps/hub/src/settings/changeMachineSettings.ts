import { Effect, Equal } from "effect";

import { InvalidImage, type machineInputs } from "@fleetfrog/protocol/dashboard/rpcs";
import { changeRoots, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { isSupportedImage } from "../images/isSupportedImage.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";

import type { DiscoveryRootChange } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { RecordChange } from "./changeSettings.ts";

export const changeMachineSettings = Effect.gen(function* () {
  const machines = yield* MachineStore;
  const groups = yield* MachineGroupStore;

  return <R>(recordChange: RecordChange<R>) => ({
    RenameMachine: Effect.fnUntraced(function* (rename: typeof machineInputs.RenameMachine.Type) {
      const before = yield* machines.findForChange(rename.machineId);
      yield* machines.rename(rename);
      yield* recordChange({
        _tag: "MachineRenamed",
        machineId: rename.machineId,
        from: machineLabel(before),
        to: machineLabel({ ...before, customName: rename.customName }),
      });
    }),
    SetMachineIcon: Effect.fnUntraced(function* (update: typeof machineInputs.SetMachineIcon.Type) {
      if (update.icon?._tag === "Upload" && !isSupportedImage(update.icon.image)) {
        return yield* new InvalidImage();
      }

      return yield* machines.setIcon(update);
    }),
    SetMachinePurpose: Effect.fnUntraced(function* (
      update: typeof machineInputs.SetMachinePurpose.Type,
    ) {
      const machine = yield* machines.findForChange(update.machineId);

      if (machine.purpose !== update.purpose) {
        yield* machines.setPurpose(update);
        yield* recordChange({
          _tag: "MachinePurposeChanged",
          machineName: machineLabel(machine),
          ...update,
        });
      }
    }),
    SetMachineLinks: Effect.fnUntraced(function* (
      update: typeof machineInputs.SetMachineLinks.Type,
    ) {
      const machine = yield* machines.findForChange(update.machineId);

      if (!Equal.equals(machine.links, update.links)) {
        yield* machines.setLinks(update);
        yield* recordChange({
          _tag: "MachineLinksChanged",
          machineName: machineLabel(machine),
          ...update,
        });
      }
    }),
    SetDiscoveryRoots: Effect.fnUntraced(function* ({
      machineId,
      ...change
    }: DiscoveryRootChange & { readonly machineId: MachineId }) {
      const machine = yield* machines.findForChange(machineId);
      const roots = changeRoots(machine.discoveryRoots, change);

      if (!Equal.equals(roots, machine.discoveryRoots)) {
        yield* machines.setDiscoveryRoots({ machineId, roots });
        yield* recordChange({
          _tag: "DiscoveryRootsChanged",
          machineId,
          machineName: machineLabel(machine),
          roots,
        });
      }
    }),
    SetMachineGroup: machines.setGroup,
    SetMachineDiskFigure: machines.setDiskFigure,
    SaveMachineGroup: groups.save,
    ArrangeMachineGroups: ({ groupIds }: typeof machineInputs.ArrangeMachineGroups.Type) =>
      groups.arrange(groupIds),
    DeleteMachineGroup: ({ groupId }: typeof machineInputs.DeleteMachineGroup.Type) =>
      groups.remove(groupId),
  });
});
