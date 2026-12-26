import { DateTime, Effect, Equal, Stream } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  FleetRpcs,
  InvalidArchiveFolder,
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
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { localWork } from "../catalogue/localWork.ts";
import { folderSessions, withFolderSessions } from "../history/folderSessions.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { searchedFolders } from "../machines/searchedFolders.ts";
import { PairingOffers } from "../pairing/pairingOffers.ts";
import { logStorageFailure, rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";
import { changeSettings } from "../settings/changeSettings.ts";
import { ChangeNotices } from "./changeNotices.ts";
import { dashboardActor } from "./dashboardActor.ts";
import { DashboardPresence } from "./dashboardPresence.ts";

import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const FleetHandlers = FleetRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const feed = yield* FleetFeed;
    const checkouts = yield* CheckoutStore;
    const presence = yield* DashboardPresence;
    const notices = yield* ChangeNotices;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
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

    const updatesToSettings = (yield* changeSettings)(recordChange);
    const machineSettings = (yield* changeMachineSettings)(recordChange);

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
      WatchGridSessions: () =>
        Stream.unwrap(
          CurrentViewer.useSync((viewer) => {
            if (viewer._tag === "Anyone") {
              return Stream.make([]);
            }

            const paths = feed.watch(viewer.role).pipe(
              Stream.map((fleet) =>
                fleet.repositories.flatMap((repository) =>
                  repository.checkouts.map(({ machineId, checkout }) => ({
                    machine: machineId,
                    path: checkout.path,
                  })),
                ),
              ),
              Stream.changesWith((left, right) => Equal.equals(left, right)),
            );

            const changes = notices.watch(viewer.userId).pipe(
              Stream.filter((topics) => topics.includes("sessions")),
              Stream.as(undefined),
              Stream.prepend([undefined]),
            );

            return Stream.zipLatest(paths, changes).pipe(
              Stream.mapEffect(([copies]) => folderSessions(sql, viewer.userId, copies)),
              Stream.changes,
            );
          }),
        ).pipe(streamStorage),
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
      RenameMachine: (input) =>
        machineSettings.RenameMachine(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineIcon: (input) =>
        machineSettings.SetMachineIcon(input).pipe(commitMachineChange(), rpcStorage),
      SaveMachineGroup: (input) =>
        machineSettings.SaveMachineGroup(input).pipe(commitMachineChange(), rpcStorage),
      ArrangeMachineGroups: (input) =>
        machineSettings.ArrangeMachineGroups(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineGroup: (input) =>
        machineSettings.SetMachineGroup(input).pipe(commitMachineChange(), rpcStorage),
      SetMachinePurpose: (input) =>
        machineSettings.SetMachinePurpose(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineLinks: (input) =>
        machineSettings.SetMachineLinks(input).pipe(commitMachineChange(), rpcStorage),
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
      SetMachineDiskFigure: (input) =>
        machineSettings.SetMachineDiskFigure(input).pipe(commitMachineChange(), rpcStorage),
      WatchLiveReadings: () => liveUsage.watch,
      ReadMachineReadings: (query) => machines.readings(query).pipe(rpcStorage),
      ReadDiskReadings: ({ machineId }) => machines.diskReadings(machineId).pipe(rpcStorage),
      WatchDiskUse: ({ machineId }) => diskUse.watch(machineId).pipe(streamStorage),
      MeasureDiskUse: ({ machineId }) => diskUse.measure(machineId),
      StopMeasuringDiskUse: ({ machineId }) => diskUse.stop(machineId),
      DeleteMachineGroup: (input) =>
        machineSettings.DeleteMachineGroup(input).pipe(commitMachineChange(), rpcStorage),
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
      ForgetCheckout: (selection) =>
        checkouts.forget(selection).pipe(Effect.andThen(feed.invalidate), rpcStorage),
      InspectCheckout: ({ machineId, path, worktree }) =>
        Effect.gen(function* () {
          yield* machines.find(machineId);
          const entries = yield* checkouts.onMachine(machineId);

          if (entries.get(path)?.unavailable || (worktree && entries.get(worktree)?.unavailable)) {
            return {
              _tag: "Failed",
              message:
                "The checkout is unavailable. Reconnect the drive or check that the agent can still read the folder.",
            } as const;
          }

          return yield* inspections.inspect({ machineId, path, worktree });
        }).pipe(rpcStorage),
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
      UpdatePolling: ({ patch }) => updatesToSettings.UpdatePolling(patch).pipe(rpcStorage),
      UpdateCleanup: ({ change }) => updatesToSettings.UpdateCleanup(change).pipe(rpcStorage),
      UpdateAutomation: ({ patch }) => updatesToSettings.UpdateAutomation(patch).pipe(rpcStorage),
      UpdatePrice: ({ change }) => updatesToSettings.UpdatePrice(change).pipe(rpcStorage),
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
