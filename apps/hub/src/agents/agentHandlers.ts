import { Effect, Stream, PubSub } from "effect";
import { SqlClient } from "effect/sql";

import {
  AgentReleasePending,
  Unauthorised,
  AgentRpcs,
  CurrentMachine,
  HubCommand,
  ScanReport,
} from "@fleetfrog/protocol/agent/rpcs";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { Alerts } from "../alerts/alerts.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { DashboardAddresses } from "../dashboard/dashboardAddresses.ts";
import { answerT3Code } from "../history/apps/t3CodeThreads.ts";
import { HistoryIngest } from "../history/historyIngest.ts";
import { recordLimits } from "../limits/machineLimits.ts";
import { readMenuBar } from "../limits/readMenuBar.ts";
import { ContainerControls } from "../machines/containerControl.ts";
import { ContainerLogs } from "../machines/containerLogs.ts";
import { clearDisabledInventory, recordContainers } from "../machines/containers.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { PackageCacheQueries } from "../machines/packageCaches.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { recordMachineSkills, skillContentsFor, skillListFor } from "../skills/machineSkills.ts";
import { checkedRelease, waitingForRelease } from "./agentRelease.ts";
import { AgentSessions } from "./agentSessions.ts";
import { AgentUpdates } from "./agentUpdates.ts";
import { FileTransfers } from "./fileTransfers.ts";
import { FolderRequests } from "./folderRequests.ts";
import { InspectionRequests } from "./inspectionRequests.ts";
import { LibraryFolderRequests } from "./libraryFolderRequests.ts";
import { beginArchiveDeletion, registerArchive } from "./sharedArchives.ts";
import { T3ProjectRequests } from "./t3ProjectRequests.ts";

export const AgentHandlers = AgentRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const auth = yield* AuthSettingsStore;
    const addresses = yield* DashboardAddresses;
    const history = yield* HistoryIngest;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
    const checkouts = yield* CheckoutStore;
    const controls = yield* ContainerControls;
    const logs = yield* ContainerLogs;
    const feed = yield* FleetFeed;
    const dispatcher = yield* ActionDispatcher;
    const folders = yield* FolderRequests;
    const libraryFolders = yield* LibraryFolderRequests;
    const t3Projects = yield* T3ProjectRequests;
    const transfers = yield* FileTransfers;
    const inspections = yield* InspectionRequests;
    const diskUse = yield* DiskUseMeasurements;
    const packageCaches = yield* PackageCacheQueries;
    const updates = yield* AgentUpdates;
    const notices = yield* ChangeNotices;
    const liveUsage = yield* LiveUsage;
    const alerts = yield* Alerts;

    return {
      Connect: ({ info, capabilities }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const { id } = yield* CurrentMachine;

            yield* machines.recordConnection({ machineId: id, info });
            yield* machines.recordPermissions(id, capabilities);

            yield* updates.connected({ machineId: id, agentVersion: info.agentVersion });
            yield* feed.invalidate;

            const commands = yield* sessions.connect({ machineId: id, capabilities });
            yield* clearDisabledInventory(sql, id, capabilities);

            return commands;
          }),
        ).pipe(streamStorage),
      Report: ({ report }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          const recorded = yield* ScanReport.match(report, {
            Discovery: Effect.fnUntraced(
              function* ({ checkouts: inventory, roots, completedAt }) {
                const { discoveryRoots, archiveFolder } = yield* machines.find(id);
                const hasFolders = discoveryRoots.length > 0 || archiveFolder !== null;

                if (roots.length === 0 && hasFolders) {
                  return true;
                }

                yield* checkouts.replace({ machineId: id, checkouts: inventory });
                yield* machines.recordRootStatuses({ machineId: id, roots });
                yield* machines.recordScan({ machineId: id, kind: "discovery", completedAt });

                return true;
              },
              Effect.catchTag("MachineNotFound", () => Effect.succeed(true)),
            ),
            Trash: ({ items }) =>
              machines.recordTrash({ machineId: id, items }).pipe(Effect.as(true)),
            Status: ({
              changed,
              removedPaths,
              unavailablePaths = [],
              discoveredRoots: roots,
              completedAt,
            }) =>
              changed.length === 0 &&
              removedPaths.length === 0 &&
              unavailablePaths.length === 0 &&
              !roots
                ? machines.recordQuietScan({ machineId: id, completedAt })
                : checkouts.apply({ machineId: id, changed, removedPaths, unavailablePaths }).pipe(
                    Effect.andThen(
                      roots ? machines.recordRootStatuses({ machineId: id, roots }) : Effect.void,
                    ),
                    Effect.andThen(
                      machines.recordScan({
                        machineId: id,
                        kind: roots ? "discovery" : "status",
                        completedAt,
                      }),
                    ),
                    Effect.as(true),
                  ),
          });

          if (recorded) {
            yield* feed.invalidate;
          }
        }).pipe(rpcStorage),
      ReportSessions: ({ counts }) =>
        CurrentMachine.use(({ id }) =>
          machines
            .recordCollectionCounts({ machineId: id, counts })
            .pipe(
              Effect.flatMap(({ changedFor }) =>
                changedFor ? notices.publish(changedFor, ["sessions"]) : Effect.void,
              ),
            ),
        ).pipe(rpcStorage),
      ReportSessionTitles: (titles) =>
        CurrentMachine.use(({ id }) => history.saveTitles(id, titles)).pipe(rpcStorage),
      ReportMissingSessions: (missing) =>
        CurrentMachine.use(({ id }) => history.closeMissing(id, missing)).pipe(
          Effect.tap(({ closedFor }) =>
            closedFor ? notices.publish(closedFor, ["sessions"]) : Effect.void,
          ),
          Effect.map(({ awaited }) => ({ awaited })),
          rpcStorage,
        ),
      ReportLimits: ({ homes }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          return yield* recordLimits({ machine: id, homes, online: yield* sessions.online });
        }).pipe(
          Effect.provideService(ChangeNotices, notices),
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(AuthSettingsStore, auth),
          rpcStorage,
        ),
      ReadMenuBar: ({ refresh }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          const { asked, reading } = yield* readMenuBar({
            machine: id,
            refresh,
            online: yield* sessions.online,
          });

          yield* Effect.forEach(
            asked,
            (machine) => sessions.send(machine, HubCommand.cases.RefreshLimits.make({})),
            { discard: true },
          );

          return reading;
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(DashboardAddresses, addresses),
          Effect.provideService(Alerts, alerts),
          Effect.provideService(AuthSettingsStore, auth),
          rpcStorage,
        ),
      ReportT3Code: ({ version, answer }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          if (yield* machines.recordT3CodeVersion({ machineId: id, version })) {
            yield* feed.invalidate;
          }

          return yield* answerT3Code({ machine: id, version, answer });
        }).pipe(
          Effect.provideService(ChangeNotices, notices),
          Effect.provideService(SqlClient.SqlClient, sql),
          rpcStorage,
        ),
      ReportCodingAgents: ({ programs }) =>
        CurrentMachine.use(({ id }) =>
          machines
            .recordCodingAgents({ machineId: id, programs })
            .pipe(Effect.flatMap((changed) => (changed ? feed.invalidate : Effect.void))),
        ).pipe(rpcStorage),
      ReadSkillList: () =>
        CurrentMachine.use(({ id }) => skillListFor(id)).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          rpcStorage,
        ),
      ReadSkillContents: ({ checksum, offset }) =>
        CurrentMachine.use(({ id }) => skillContentsFor(id, checksum, offset)).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          rpcStorage,
        ),
      ReportSkills: ({ report }) =>
        CurrentMachine.use(({ id }) => recordMachineSkills(id, report)).pipe(
          Effect.provideService(ChangeNotices, notices),
          Effect.provideService(SqlClient.SqlClient, sql),
          rpcStorage,
        ),
      HistoryPositions: (payload) => CurrentMachine.use(({ id }) => history.positions(id, payload)),
      HistoryBatch: (payload) => CurrentMachine.use(({ id }) => history.append(id, payload)),
      HistoryActivity: (payload) =>
        CurrentMachine.use(({ id }) => history.saveActivity(id, payload)),
      Heartbeat: () => CurrentMachine.use(({ id }) => sessions.heartbeat(id)),
      Advertise: ({ capabilities }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          yield* sessions.advertise({ machineId: id, capabilities });
          const { repositoriesChanged } = yield* machines.recordPermissions(id, capabilities);
          yield* clearDisabledInventory(sql, id, capabilities);
          yield* feed.invalidate;

          if (repositoriesChanged) {
            yield* sessions.reconfigure(id);
          }
        }).pipe(rpcStorage),
      ReportContainerLogs: ({ requestId, page }) =>
        CurrentMachine.use(({ id }) => logs.answer({ machineId: id, requestId, value: page })),
      ReportContainerControl: ({ requestId, result }) =>
        CurrentMachine.use(({ id }) =>
          controls.answer({ machineId: id, requestId, value: result }),
        ),
      ReportContainers: ({ reading }) =>
        CurrentMachine.use(({ id }) =>
          recordContainers(sql, sessions, id, reading).pipe(
            Effect.andThen(PubSub.publish(controls.readings, undefined)),
            Effect.asVoid,
            rpcStorage,
          ),
        ),
      ReportUsage: ({ usage, tailscaleNode, readyToMeasureDisk }) =>
        CurrentMachine.use(({ id }) =>
          machines
            .recordUsage({ machineId: id, usage, tailscaleNode })
            .pipe(
              Effect.andThen(feed.invalidate),
              Effect.andThen(
                readyToMeasureDisk === undefined
                  ? Effect.void
                  : diskUse.updateReadiness(id, readyToMeasureDisk),
              ),
            ),
        ).pipe(rpcStorage),
      ReportLiveUsage: ({ usage }) =>
        CurrentMachine.use(({ id }) => liveUsage.record({ machineId: id, usage })),
      BeginArchiveDeletion: ({ runId }) =>
        CurrentMachine.use(({ id }) => beginArchiveDeletion(sql, id, runId)).pipe(rpcStorage),
      RegisterArchive: ({ runId, record }) =>
        CurrentMachine.use(({ id }) => registerArchive(sql, { runId, machineId: id }, record)).pipe(
          Effect.tap((saved) => (saved ? feed.invalidate : Effect.void)),
          rpcStorage,
        ),
      ReportAction: ({ runId, update }) =>
        CurrentMachine.use(({ id }) => dispatcher.receive({ machineId: id, runId, update })).pipe(
          rpcStorage,
        ),
      ReportAgentSettings: ({ requestId, ...value }) =>
        CurrentMachine.use(({ id }) =>
          sessions.settings.answer({ machineId: id, requestId, value }),
        ),
      ReportTransfer: ({ requestId, reply }) =>
        CurrentMachine.use(({ id }) =>
          transfers.answer({ machineId: id, requestId, value: reply }),
        ),
      ReportLibraryFolder: ({ requestId, reply }) =>
        CurrentMachine.use(({ id }) => libraryFolders.answer({ machineId: id, requestId, reply })),
      ReportFolder: ({ requestId, outcome }) =>
        CurrentMachine.use(({ id }) => folders.answer({ machineId: id, requestId, outcome })),
      ReportT3Projects: ({ requestId, reply }) =>
        CurrentMachine.use(({ id }) => t3Projects.answer({ machineId: id, requestId, reply })),
      ReportInspection: ({ requestId, result }) =>
        CurrentMachine.use(({ id }) => inspections.answer({ machineId: id, requestId, result })),
      ReportPackageCaches: ({ requestId, result }) =>
        CurrentMachine.use(({ id }) =>
          packageCaches.answer({ machineId: id, requestId, value: result }),
        ),
      ReportDiskUse: ({ requestId, result }) =>
        CurrentMachine.use(({ id }) => diskUse.receive({ machineId: id, requestId, result })).pipe(
          rpcStorage,
        ),
      TargetVersion: () =>
        Effect.gen(function* () {
          const release = yield* checkedRelease(updates.release);

          if (release !== null && release !== "unknown") {
            const { id } = yield* CurrentMachine;

            const machine = yield* machines.find(id).pipe(
              Effect.catchTag("MachineNotFound", () => new Unauthorised()),
              rpcStorage,
            );

            if (waitingForRelease(release, machine.info)) {
              return yield* new AgentReleasePending({
                message: `FleetFrog ${updates.targetVersion} isn't available yet. Try again after it's released.`,
              });
            }
          }

          return { version: updates.targetVersion };
        }),
      ReportUpdateFailure: (failure) =>
        CurrentMachine.use(({ id }) =>
          updates.fail({ ...failure, machineId: id }).pipe(Effect.andThen(feed.invalidate)),
        ).pipe(rpcStorage),
    };
  }),
);
