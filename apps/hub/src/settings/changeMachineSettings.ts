import { Effect, Equal } from "effect";
import { SqlClient } from "effect/sql";

import {
  FeatureOffOnMachine,
  FeatureUnsupported,
  InvalidArchiveFolder,
  InvalidImage,
  type machineInputs,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { archiveFolderProblem } from "@fleetfrog/protocol/domain/archiveFolder";
import { changeRoots, collectionTargets, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AgentSessions } from "../agents/agentSessions.ts";
import { knownIcon } from "../icons/iconPictures.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { SandboxesPlaceStore } from "../sandboxes/sandboxesPlaceStore.ts";

import type { CollectionChange, DiscoveryRootChange } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

import type { RecordChange } from "./changeSettings.ts";

export const changeMachineSettings = Effect.gen(function* () {
  const machines = yield* MachineStore;
  const sessions = yield* AgentSessions;
  const groups = yield* MachineGroupStore;
  const sql = yield* SqlClient.SqlClient;
  const placement = yield* SandboxesPlaceStore;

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
      const { icon } = update;

      if (
        (icon?._tag === "Logo" || icon?._tag === "Device") &&
        !knownIcon(icon._tag.toLowerCase() + ":" + icon.name)
      ) {
        return yield* new InvalidImage();
      }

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
    SetMachineSshName: Effect.fnUntraced(function* (
      update: typeof machineInputs.SetMachineSshName.Type,
    ) {
      const machine = yield* machines.findForChange(update.machineId);

      if (machine.sshName !== update.sshName) {
        yield* machines.setSshName(update);
        yield* recordChange({
          _tag: "MachineSshNameChanged",
          machineName: machineLabel(machine),
          ...update,
        });
      }
    }),
    SetMachineFleetStats: Effect.fnUntraced(function* (
      update: typeof machineInputs.SetMachineFleetStats.Type,
    ) {
      const machine = yield* machines.findForChange(update.machineId);

      if (machine.includeInFleetStats !== update.includeInFleetStats) {
        yield* machines.setFleetStats(update);
        yield* recordChange({
          _tag: "MachineFleetStatsChanged",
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
    SetSessionCollection: Effect.fnUntraced(function* (
      update: CollectionChange & { readonly machineId: MachineId },
    ) {
      const machine = yield* machines.findForChange(update.machineId);
      const { machineId, enabled } = update;

      const capabilities = (yield* sessions.online).get(machineId)?.capabilities;
      const targets = collectionTargets(machine, update, capabilities);

      for (const { tool, enabled: current } of targets) {
        if (current === enabled) {
          continue;
        }

        yield* machines.setSessionCollection({ machineId, tool, enabled });
        yield* recordChange({
          _tag: "SessionCollectionChanged",
          machineName: machineLabel(machine),
          machineId,
          tool,
          enabled,
        });
      }

      return targets.length > 0;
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
    SetArchiveFolder: Effect.fnUntraced(function* ({
      machineId,
      folder,
    }: {
      readonly machineId: MachineId;
      readonly folder: string | null;
    }) {
      const machine = yield* machines.findForChange(machineId);
      const trimmed = folder?.trim() ?? null;

      const reason =
        trimmed === null
          ? null
          : archiveFolderProblem({
              folder: trimmed,
              home: machine.info.homeDirectory,
              roots: machine.discoveryRoots,
            });

      if (reason !== null) {
        return yield* new InvalidArchiveFolder({ reason });
      }

      yield* machines.setArchiveFolder({ machineId, folder: trimmed });

      return yield* recordChange({
        _tag: "ArchiveFolderChanged",
        machineId,
        machineName: machineLabel(machine),
        folder: trimmed,
      });
    }),
    SetMachineFeature: Effect.fnUntraced(function* (update: {
      readonly machineId: MachineId;
      readonly feature: MachineFeature;
      readonly enabled: boolean;
    }) {
      const machine = yield* machines.findForChange(update.machineId);

      if (update.enabled && !supports(machine, update.feature)) {
        return yield* new FeatureUnsupported({ feature: update.feature });
      }

      if (update.enabled && update.feature === "repositories" && !machine.allowsRepositories) {
        return yield* new FeatureOffOnMachine({ feature: update.feature });
      }

      if (machine.chosenFeatures[update.feature] === update.enabled) {
        return undefined;
      }

      yield* machines.setFeature(update);

      return yield* recordChange({
        _tag: "MachineFeatureChanged",
        machineName: machineLabel(machine),
        ...update,
      });
    }),
    SetMachineGroup: machines.setGroup,
    SetMachineDiskFigure: machines.setDiskFigure,
    SaveMachineGroup: groups.save,
    ArrangeMachineGroups: ({ groupIds }: typeof machineInputs.ArrangeMachineGroups.Type) =>
      groups.arrange(groupIds),
    DeleteMachineGroup: ({ groupId }: typeof machineInputs.DeleteMachineGroup.Type) =>
      groups.remove(groupId).pipe(Effect.andThen(sql.afterCommit(placement.reload))),
  });
});
