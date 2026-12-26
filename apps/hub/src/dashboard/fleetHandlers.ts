import { DateTime, Effect, Equal, Stream } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  FleetRpcs,
  InvalidArchiveFolder,
  InvalidImage,
  RefreshTarget,
  isSignedInAdmin,
  viewerRole,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { checkArchiveFolder } from "@fleetfrog/protocol/domain/archiveFolder";
import { changeRoots, FolderOutcome, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { batchFleetChanges, fleetViewHeader } from "@fleetfrog/protocol/domain/fleetChange";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { FolderRequests } from "../agents/folderRequests.ts";
import { InspectionRequests } from "../agents/inspectionRequests.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { localWork } from "../catalogue/localWork.ts";
import { withFolderSessions } from "../history/folderSessions.ts";
import { isSupportedImage } from "../images/isSupportedImage.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { searchedFolders } from "../machines/searchedFolders.ts";
import { PairingOffers } from "../pairing/pairingOffers.ts";
import { logStorageFailure, rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { PriceStore } from "../settings/priceStore.ts";
import { ChangeNotices } from "./changeNotices.ts";
import { dashboardActor } from "./dashboardActor.ts";
import { DashboardPresence } from "./dashboardPresence.ts";

import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const FleetHandlers = FleetRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const feed = yield* FleetFeed;
    const presence = yield* DashboardPresence;
    const notices = yield* ChangeNotices;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
    const groups = yield* MachineGroupStore;
    const polling = yield* PollingStore;
    const cleanup = yield* CleanupStore;
    const automation = yield* AutomationStore;
    const prices = yield* PriceStore;
    const offers = yield* PairingOffers;
    const audit = yield* AuditLog;
    const folders = yield* FolderRequests;
    const inspections = yield* InspectionRequests;
    const diskUse = yield* DiskUseMeasurements;
    const updates = yield* AgentUpdates;
    const liveUsage = yield* LiveUsage;

    const viewerId = CurrentViewer.useSync((viewer) =>
      viewer._tag === "Anyone" ? null : viewer.userId,
    );

    const recordChange = (event: SharedEvent) =>
      dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by)));

    const recordCompleted = (event: SharedEvent, machineId: MachineId) =>
      recordChange(event).pipe(
        Effect.catch(logStorageFailure),
        Effect.annotateLogs({ event: event._tag, machineId }),
      );

    const commitMachineChange =
      (notify: Effect.Effect<void> = Effect.void) =>
      <E, R>(change: Effect.Effect<void, E, R>) =>
        change.pipe(
          sql.withTransaction,
          Effect.andThen(feed.invalidate),
          Effect.andThen(notify),
          Effect.uninterruptible,
        );

    return {
      WatchFleet: (_, { headers }) =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) => {
            const view = headers[fleetViewHeader];

            const changes = feed.changesFor(
              viewerRole(viewer),
              view === "overview" ? "overview" : "full",
            );

            const visible = isSignedInAdmin(viewer)
              ? changes
              : Stream.map(changes, (change) => ({
                  ...change,
                  failedBackup: null,
                  rejectedGithubOwners: [],
                  githubTokenExpiries: [],
                  tailscaleFailure: null,
                  changedMachines: change.changedMachines.map((changed) => ({
                    ...changed,
                    machine: { ...changed.machine, tailscale: null },
                  })),
                }));

            return view === "batched" ? batchFleetChanges(visible) : visible;
          }),
        ).pipe(streamStorage),
      StayPresent: () => presence.watch,
      WatchLocalWork: (input) =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) => {
            const pages = Stream.zipLatest(
              feed.watch(viewerRole(viewer)),
              Stream.tick("1 minute"),
            ).pipe(
              Stream.mapEffect(([fleet]) =>
                Effect.map(DateTime.now, (now) => localWork(fleet, input, now, viewerRole(viewer))),
              ),
              Stream.changes,
            );

            if (viewer._tag === "Anyone") {
              return pages;
            }

            const sessionUpdates = notices.watch(viewer.userId).pipe(
              Stream.filter((topics) => topics.includes("sessions")),
              Stream.as(undefined),
              Stream.prepend([undefined]),
            );

            return Stream.zipLatest(pages, sessionUpdates).pipe(
              Stream.mapEffect(([page]) => withFolderSessions(sql, viewer.userId, page)),
              Stream.changes,
            );
          }),
        ).pipe(streamStorage),
      WatchChanges: () =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) =>
            viewer._tag === "SignedIn" ? notices.watch(viewer.userId) : Stream.never,
          ),
        ),
      Refresh: ({ target }) =>
        RefreshTarget.match(target, {
          All: () => sessions.refresh("all"),
          Machine: ({ machineId }) =>
            machines.find(machineId).pipe(Effect.andThen(sessions.refresh([machineId]))),
        }).pipe(rpcStorage),
      RenameMachine: (rename) =>
        Effect.gen(function* () {
          const before = yield* machines.findForChange(rename.machineId);

          yield* machines.rename(rename);
          yield* recordChange({
            _tag: "MachineRenamed",
            machineId: rename.machineId,
            from: machineLabel(before),
            to: machineLabel({ ...before, customName: rename.customName }),
          });
        }).pipe(commitMachineChange(), rpcStorage),
      SetMachineIcon: (update) =>
        Effect.gen(function* () {
          if (update.icon?._tag === "Upload" && !isSupportedImage(update.icon.image)) {
            return yield* new InvalidImage();
          }

          return yield* machines.setIcon(update);
        }).pipe(commitMachineChange(), rpcStorage),
      SaveMachineGroup: (saved) => groups.save(saved).pipe(commitMachineChange(), rpcStorage),
      ArrangeMachineGroups: ({ groupIds }) =>
        groups.arrange(groupIds).pipe(commitMachineChange(), rpcStorage),
      SetMachineGroup: (update) =>
        machines.setGroup(update).pipe(commitMachineChange(), rpcStorage),
      SetMachinePurpose: (update) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(update.machineId);

          if (machine.purpose === update.purpose) {
            return;
          }

          yield* machines.setPurpose(update);
          yield* recordChange({
            _tag: "MachinePurposeChanged",
            machineName: machineLabel(machine),
            ...update,
          });
        }).pipe(commitMachineChange(), rpcStorage),
      SetMachineLinks: (update) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(update.machineId);

          if (Equal.equals(machine.links, update.links)) {
            return;
          }

          yield* machines.setLinks(update);
          yield* recordChange({
            _tag: "MachineLinksChanged",
            machineName: machineLabel(machine),
            ...update,
          });
        }).pipe(commitMachineChange(), rpcStorage),
      SetMachineFeature: (update) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(update.machineId);

          if (machine.features[update.feature] === update.enabled) {
            return;
          }

          yield* machines.setFeature(update);
          yield* recordChange({
            _tag: "MachineFeatureChanged",
            machineName: machineLabel(machine),
            ...update,
          });
        }).pipe(commitMachineChange(sessions.reconfigure(update.machineId)), rpcStorage),
      SetMachineDiskFigure: (update) =>
        machines.setDiskFigure(update).pipe(commitMachineChange(), rpcStorage),
      WatchLiveReadings: () => liveUsage.watch,
      ReadMachineReadings: (query) => machines.readings(query).pipe(rpcStorage),
      ReadDiskReadings: ({ machineId }) => machines.diskReadings(machineId).pipe(rpcStorage),
      WatchDiskUse: ({ machineId }) => diskUse.watch(machineId).pipe(streamStorage),
      MeasureDiskUse: ({ machineId }) => diskUse.measure(machineId),
      StopMeasuringDiskUse: ({ machineId }) => diskUse.stop(machineId),
      DeleteMachineGroup: ({ groupId }) =>
        groups.remove(groupId).pipe(commitMachineChange(), rpcStorage),
      SetDiscoveryRoots: ({ machineId, ...change }) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(machineId);
          const roots = changeRoots(machine.discoveryRoots, change);

          if (Equal.equals(roots, machine.discoveryRoots)) {
            return;
          }

          yield* machines.setDiscoveryRoots({ machineId, roots });
          yield* recordChange({
            _tag: "DiscoveryRootsChanged",
            machineId,
            machineName: machineLabel(machine),
            roots,
          });
        }).pipe(commitMachineChange(sessions.reconfigure(machineId)), rpcStorage),
      SetSessionCollection: (update) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(update.machineId);

          if (
            machine.sessionCollection.some(
              ({ tool, enabled }) => tool === update.tool && enabled === update.enabled,
            )
          ) {
            return;
          }

          yield* machines.setSessionCollection(update);
          yield* recordChange({
            _tag: "SessionCollectionChanged",
            machineName: machineLabel(machine),
            ...update,
          });
        }).pipe(commitMachineChange(sessions.reconfigure(update.machineId)), rpcStorage),
      CreateRepositoryFolder: ({ machineId, path }) =>
        Effect.gen(function* () {
          const machine = yield* machines.find(machineId);
          const { discoveryRoots, archiveFolder } = searchedFolders(machine);

          if (!discoveryRoots.includes(path) && archiveFolder !== path) {
            return FolderOutcome.cases.Failed.make({
              message: `${path} isn't one of ${machineLabel(machine)}'s repository folders or its Archive folder.`,
            });
          }

          const outcome = yield* folders.create(machineId, path);

          if (outcome._tag === "Created") {
            yield* recordCompleted(
              {
                _tag: "RepositoryFolderCreated",
                machineId,
                machineName: machineLabel(machine),
                path,
              },
              machineId,
            );
          }

          return outcome;
        }).pipe(rpcStorage),
      InspectCheckout: ({ machineId, path, worktree }) =>
        machines
          .find(machineId)
          .pipe(Effect.andThen(inspections.inspect({ machineId, path, worktree })), rpcStorage),
      RemoveMachine: ({ machineId }) =>
        Effect.gen(function* () {
          const machine = yield* machines.find(machineId);

          yield* machines.remove(machineId);
          yield* recordChange({
            _tag: "MachineRemoved",
            machineId,
            machineName: machineLabel(machine),
          });
        }).pipe(commitMachineChange(sessions.disconnect(machineId)), rpcStorage),
      UpdateAgent: ({ machineId }) =>
        Effect.gen(function* () {
          const started = yield* updates.start({ machineId, automatic: false });

          yield* feed.invalidate;
          yield* recordCompleted(started, machineId);
        }).pipe(rpcStorage),
      UpdatePolling: ({ patch }) =>
        polling
          .update(patch, (applied) => recordChange({ _tag: "PollingChanged", patch: applied }))
          .pipe(rpcStorage),
      UpdateCleanup: ({ change }) =>
        cleanup
          .update(change, (applied) => recordChange({ _tag: "CleanupChanged", change: applied }))
          .pipe(rpcStorage),
      UpdateAutomation: ({ patch }) =>
        automation
          .update(patch, (applied) => recordChange({ _tag: "AutomationChanged", patch: applied }))
          .pipe(rpcStorage),
      UpdatePrice: ({ change }) =>
        prices
          .update(change, (applied) => recordChange({ _tag: "PriceChanged", ...applied }))
          .pipe(Effect.andThen(notices.publish("everyone", ["sessions"])), rpcStorage),
      SetArchiveFolder: ({ machineId, folder }) =>
        Effect.gen(function* () {
          const machine = yield* machines.findForChange(machineId);
          const trimmed = folder?.trim() ?? null;

          if (
            trimmed !== null &&
            checkArchiveFolder({
              folder: trimmed,
              home: machine.info.homeDirectory,
              roots: machine.discoveryRoots,
            })._tag !== "Valid"
          ) {
            return yield* new InvalidArchiveFolder();
          }

          yield* machines.setArchiveFolder({ machineId, folder: trimmed });

          return yield* recordChange({
            _tag: "ArchiveFolderChanged",
            machineId,
            machineName: machineLabel(machine),
            folder: trimmed,
          });
        }).pipe(commitMachineChange(sessions.reconfigure(machineId)), rpcStorage),
      CreatePairingOffer: (settings) =>
        viewerId.pipe(
          Effect.flatMap((createdBy) => offers.create({ kind: "NewMachine", createdBy, settings })),
        ),
      CreatePairingOfferFor: ({ machineId }) =>
        Effect.gen(function* () {
          yield* machines.find(machineId);

          return yield* offers.create({
            kind: "KnownMachine",
            machineId,
            createdBy: yield* viewerId,
          });
        }).pipe(rpcStorage),
    };
  }),
);
