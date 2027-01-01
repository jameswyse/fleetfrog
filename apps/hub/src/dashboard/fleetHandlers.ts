import { randomUUID } from "node:crypto";

import { DateTime, Effect, Equal, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import {
  CurrentViewer,
  FleetRpcs,
  RefreshTarget,
  SessionCollectionUnavailable,
  isSignedInAdmin,
  viewerRole,
  TraceReceiverMissing,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { logProblem } from "@fleetfrog/protocol/domain/containerLogs";
import { batchFleetChanges, fleetViewHeader } from "@fleetfrog/protocol/domain/fleetChange";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { PackageCacheResult } from "@fleetfrog/protocol/domain/packageCaches";
import { iconHeader } from "@fleetfrog/protocol/domain/savedIcon";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { changeMenuBar } from "../agents/changeMenuBar.ts";
import { inspectCheckout } from "../agents/inspectCheckout.ts";
import { InspectionRequests } from "../agents/inspectionRequests.ts";
import { manageAgent, agentProblem } from "../agents/manageAgent.ts";
import { inspectSharedArchive } from "../agents/sharedArchives.ts";
import { Alerts } from "../alerts/alerts.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { localWork } from "../catalogue/localWork.ts";
import { folderSessions, withFolderSessions } from "../history/folderSessions.ts";
import { TraceControl } from "../hubTracing.ts";
import { displayedGroup, displayedMachineIcon, groupIconMode } from "../icons/dashboardIcons.ts";
import { readInstallation } from "../installation/readInstallation.ts";
import { ReleaseCheck } from "../installation/releaseCheck.ts";
import { ContainerControls, refused } from "../machines/containerControl.ts";
import { ContainerLogs } from "../machines/containerLogs.ts";
import { checkContainerUpdates, watchContainers } from "../machines/containers.ts";
import { createRepositoryFolder } from "../machines/createRepositoryFolder.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { PackageCacheActions } from "../machines/packageCacheActions.ts";
import { removeMachine } from "../machines/removeMachine.ts";
import { saveMachineGroups } from "../machines/saveMachineGroups.ts";
import { PairingOffers } from "../pairing/pairingOffers.ts";
import { logStorageFailure, rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";
import { changeSettings } from "../settings/changeSettings.ts";
import { ChangeNotices } from "./changeNotices.ts";
import { dashboardActor } from "./dashboardActor.ts";
import { DashboardPresence } from "./dashboardPresence.ts";

import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";

export const FleetHandlers = FleetRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const caches = yield* PackageCacheActions;
    const controls = yield* ContainerControls;
    const logs = yield* ContainerLogs;
    const feed = yield* FleetFeed;
    const alerts = yield* Alerts;
    const checkouts = yield* CheckoutStore;
    const presence = yield* DashboardPresence;
    const notices = yield* ChangeNotices;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
    const saveGroups = yield* saveMachineGroups;
    const offers = yield* PairingOffers;
    const audit = yield* AuditLog;
    const createFolder = yield* createRepositoryFolder;
    const shared = yield* inspectSharedArchive;
    const inspect = yield* inspectCheckout;
    const inspections = yield* InspectionRequests;
    const diskUse = yield* DiskUseMeasurements;
    const updates = yield* AgentUpdates;
    const releases = yield* ReleaseCheck;
    const liveUsage = yield* LiveUsage;
    const remove = yield* removeMachine;
    const installation = yield* readInstallation;

    const viewerId = CurrentViewer.useSync((viewer) =>
      viewer._tag === "Anyone" ? null : viewer.userId,
    );

    const alertReader = CurrentViewer.useSync((viewer) => ({
      role: viewerRole(viewer),
      signedIn: viewer._tag === "SignedIn",
    }));

    const recordChange = (event: SharedEvent) =>
      dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by)));

    const tracing = yield* TraceControl;
    const updatesToSettings = (yield* changeSettings)(recordChange);
    const machineSettings = (yield* changeMachineSettings)(recordChange);
    const manage = yield* manageAgent;
    const setMenuBar = yield* changeMenuBar;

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

            const admin = isSignedInAdmin(viewer);
            const iconMode = groupIconMode(headers[iconHeader]);

            const supported =
              admin && iconMode === "open"
                ? changes
                : Stream.map(changes, (change) => ({
                    ...change,
                    changedMachines: change.changedMachines.map(({ machine, ...changed }) => ({
                      ...changed,
                      machine: {
                        ...machine,
                        tailscale: admin ? machine.tailscale : null,
                        customIcon:
                          iconMode === "open"
                            ? machine.customIcon
                            : displayedMachineIcon(machine.customIcon),
                      },
                    })),
                    groups: change.groups.map((group) => displayedGroup(group, iconMode)),
                  }));

            return view === "batched" ? batchFleetChanges(supported) : supported;
          }),
        ).pipe(streamStorage),
      WatchAlerts: () => Stream.unwrap(Effect.map(alertReader, alerts.watch)),
      WatchPastAlerts: (query) =>
        Stream.unwrap(Effect.map(alertReader, (reader) => alerts.watchPast(reader, query))).pipe(
          streamStorage,
        ),
      DismissAlert: (dismissal) =>
        Effect.flatMap(alertReader, (reader) =>
          alerts.dismiss(reader, dismissal, recordChange),
        ).pipe(rpcStorage),
      WatchAlertsTurnedOff: () => Stream.unwrap(Effect.map(alertReader, alerts.watchTurnedOff)),
      SwitchAlert: (change) =>
        Effect.flatMap(alertReader, (reader) => alerts.turn(reader, change, recordChange)).pipe(
          Effect.asVoid,
          rpcStorage,
        ),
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
              Stream.mapEffect(([copies]) =>
                folderSessions(sql, { owner: viewer.userId, projects: "all" }, copies),
              ),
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
      SaveMachineGroups: (input, { headers }) =>
        saveGroups(input, groupIconMode(headers[iconHeader])).pipe(
          Effect.andThen(feed.invalidate),
          Effect.uninterruptible,
          rpcStorage,
        ),
      SaveMachineGroup: (input, { headers }) =>
        machineSettings
          .SaveMachineGroup({ ...input, iconMode: groupIconMode(headers[iconHeader]) })
          .pipe(commitMachineChange(), rpcStorage),
      ArrangeMachineGroups: (input) =>
        machineSettings.ArrangeMachineGroups(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineGroup: (input) =>
        machineSettings.SetMachineGroup(input).pipe(commitMachineChange(), rpcStorage),
      SetMachinePurpose: (input) =>
        machineSettings.SetMachinePurpose(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineSshName: (input) =>
        machineSettings.SetMachineSshName(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineFleetStats: (input) =>
        machineSettings.SetMachineFleetStats(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineLinks: (input) =>
        machineSettings.SetMachineLinks(input).pipe(commitMachineChange(), rpcStorage),
      SetMachineFeature: (update) =>
        machineSettings
          .SetMachineFeature(update)
          .pipe(commitMachineChange(sessions.reconfigure(update.machineId)), rpcStorage),
      ManageAgent: (input) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? manage(input, viewer.userId)
            : Effect.succeed(agentProblem("Sign in as an admin to manage agents.")),
        ).pipe(rpcStorage),
      SetMenuBar: setMenuBar,
      SetMachineDiskFigure: (input) =>
        machineSettings.SetMachineDiskFigure(input).pipe(commitMachineChange(), rpcStorage),
      CheckContainerUpdates: ({ machine }) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? checkContainerUpdates(sessions, machine)
            : Effect.succeed("Sign in as an admin to check for updates."),
        ),
      WatchContainerLogs: (input) =>
        Stream.unwrap(
          CurrentViewer.use((viewer) =>
            isSignedInAdmin(viewer)
              ? logs.open(input, viewer.userId)
              : Effect.succeed(Stream.succeed(logProblem("Denied"))),
          ),
        ).pipe(streamStorage),
      UpdateService: (input) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? controls.services.run(input, viewer.userId)
            : Effect.succeed(refused("Sign in as an admin to update services.")),
        ).pipe(rpcStorage),
      MeasurePackageCaches: ({ machine }) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? caches.measure(machine, viewer.userId)
            : Effect.succeed(
                PackageCacheResult.cases.Skipped.make({
                  message: "Sign in as an admin to measure package caches.",
                }),
              ),
        ).pipe(rpcStorage),
      CleanPackageCache: (input) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? caches.clean(input, viewer.userId)
            : Effect.succeed(
                PackageCacheResult.cases.Skipped.make({
                  message: "Sign in as an admin to clean up package caches.",
                }),
              ),
        ).pipe(rpcStorage),
      CleanContainers: (input) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? controls.cleanup.run(input, viewer.userId)
            : Effect.succeed(refused("Sign in as an admin to clean up Docker.")),
        ).pipe(rpcStorage),
      ControlContainers: (input) =>
        CurrentViewer.use((viewer) =>
          isSignedInAdmin(viewer)
            ? controls.run(input, viewer.userId)
            : Effect.succeed(refused("Sign in as an admin to control containers.")),
        ).pipe(rpcStorage),
      WatchContainers: () =>
        watchContainers(
          sql,
          Stream.merge(presence.containers.watch, Stream.fromPubSub(controls.readings)),
        ).pipe(streamStorage),
      WatchLiveReadings: () => liveUsage.watch,
      ReadMachineReadings: (query) => machines.readings(query).pipe(rpcStorage),
      ReadDiskReadings: ({ machineId }) => machines.diskReadings(machineId).pipe(rpcStorage),
      ReadInstallation: () =>
        Effect.gen(function* () {
          const read = yield* installation;

          return (yield* viewerId) === null ? { ...read, people: null } : read;
        }).pipe(rpcStorage),
      MeasureCopies: ({ machineId }) => diskUse.measureCopies(machineId),
      WatchDiskUse: ({ machineId }) => diskUse.watch(machineId).pipe(streamStorage),
      MeasureDiskUse: ({ machineId }) => diskUse.measure(machineId),
      StopMeasuringDiskUse: ({ machineId }) => diskUse.stop(machineId),
      DeleteMachineGroup: (input) =>
        machineSettings.DeleteMachineGroup(input).pipe(commitMachineChange(), rpcStorage),
      SetDiscoveryRoots: (input) =>
        machineSettings
          .SetDiscoveryRoots(input)
          .pipe(commitMachineChange(sessions.reconfigure(input.machineId)), rpcStorage),
      SetSessionCollection: (update) =>
        machineSettings.SetSessionCollection(update).pipe(
          Effect.flatMap((available) =>
            available ? Effect.void : Effect.fail(new SessionCollectionUnavailable()),
          ),
          commitMachineChange(sessions.reconfigure(update.machineId)),
          rpcStorage,
        ),
      CreateRepositoryFolder: (input) =>
        createFolder(input, (event) => recordCompleted(event, input.machineId)).pipe(rpcStorage),
      ForgetCheckout: (selection) =>
        checkouts.forget(selection).pipe(Effect.andThen(feed.invalidate), rpcStorage),
      ReviewSharedArchive: (selection) =>
        machines.find(selection.machineId).pipe(Effect.andThen(shared(selection)), rpcStorage),
      FindBorrowingClones: ({ machineId, path }) =>
        machines
          .find(machineId)
          .pipe(Effect.andThen(inspections.borrowingClones(machineId, path)), rpcStorage),
      InspectCheckout: (selection) =>
        machines.find(selection.machineId).pipe(Effect.andThen(inspect(selection)), rpcStorage),
      RemoveMachine: ({ machineId }) => remove(machineId, recordChange).pipe(rpcStorage),
      UpdateAgent: ({ machineId }) =>
        Effect.gen(function* () {
          const started = yield* updates.start({ machineId, automatic: false });

          yield* feed.invalidate;
          yield* recordCompleted(started, machineId);
        }).pipe(rpcStorage),
      CheckForUpdates: () => releases.checkNow,
      UpdatePolling: ({ patch }) => updatesToSettings.UpdatePolling(patch).pipe(rpcStorage),
      UpdateCleanup: ({ change }) => updatesToSettings.UpdateCleanup(change).pipe(rpcStorage),
      WatchTracing: () => tracing.changes,
      SetTracing: (next) =>
        Effect.gen(function* () {
          const status = yield* tracing.read;

          if (status.destination === null || status.development) {
            return yield* new TraceReceiverMissing();
          }

          return yield* updatesToSettings.SetTracing(next);
        }).pipe(rpcStorage),
      UpdateAutomation: ({ patch }) => updatesToSettings.UpdateAutomation(patch).pipe(rpcStorage),
      UpdatePrice: ({ change }) => updatesToSettings.UpdatePrice(change).pipe(rpcStorage),
      SetArchiveFolder: (update) =>
        machineSettings
          .SetArchiveFolder(update)
          .pipe(commitMachineChange(sessions.reconfigure(update.machineId)), rpcStorage),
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
      ApproveMachine: ({ challenge, target }) =>
        Effect.gen(function* () {
          const createdBy = yield* viewerId;
          const mac = !Schema.is(MachineId)(target) && "platform" in target;
          const choice = mac ? target.machineId : target;
          const platform = mac ? target.platform : undefined;

          if (!Schema.is(MachineId)(choice)) {
            const machineId = MachineId.make(randomUUID());

            const settings = choice ?? {
              purpose: null,
              features: { repositories: true, sessions: true },
            };

            return yield* offers.approve(
              { kind: "NewMachine", createdBy, settings, machineId },
              challenge,
              platform,
            );
          }

          yield* machines.find(choice);

          return yield* offers.approve(
            { kind: "KnownMachine", createdBy, machineId: choice },
            challenge,
            platform,
          );
        }).pipe(rpcStorage),
    };
  }),
);
