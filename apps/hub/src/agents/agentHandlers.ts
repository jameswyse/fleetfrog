import { Effect, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { AgentRpcs, CurrentMachine, ScanReport } from "@fleetfrog/protocol/agent/rpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { HistoryIngest } from "../history/historyIngest.ts";
import { recordLimits } from "../limits/machineLimits.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { AgentSessions } from "./agentSessions.ts";
import { AgentUpdates } from "./agentUpdates.ts";
import { FolderRequests } from "./folderRequests.ts";
import { InspectionRequests } from "./inspectionRequests.ts";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

export const AgentHandlers = AgentRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const auth = yield* AuthSettingsStore;
    const history = yield* HistoryIngest;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
    const checkouts = yield* CheckoutStore;
    const feed = yield* FleetFeed;
    const dispatcher = yield* ActionDispatcher;
    const folders = yield* FolderRequests;
    const inspections = yield* InspectionRequests;
    const updates = yield* AgentUpdates;
    const notices = yield* ChangeNotices;

    const tellOwner = Effect.fnUntraced(function* (machine: MachineId, topic: ChangeTopic) {
      const owners = yield* sql`select owner from machines
        where id=${machine} and owner is not null`.pipe(Effect.flatMap(decodeOwners));

      yield* Effect.forEach(owners, ({ owner }) => notices.publish(owner, [topic]), {
        discard: true,
      });
    });

    return {
      Connect: ({ info, capabilities }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const { id } = yield* CurrentMachine;

            yield* machines.recordConnection({ machineId: id, info });
            yield* updates.connected({ machineId: id, agentVersion: info.agentVersion });
            yield* feed.invalidate;

            return yield* sessions.connect({ machineId: id, capabilities });
          }),
        ).pipe(streamStorage),
      Report: ({ report }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          yield* ScanReport.match(report, {
            Discovery: Effect.fnUntraced(
              function* ({ checkouts: inventory, roots, completedAt }) {
                const { discoveryRoots, archiveFolder } = yield* machines.find(id);
                const hasFolders = discoveryRoots.length > 0 || archiveFolder !== null;

                if (roots.length === 0 && hasFolders) {
                  return;
                }

                yield* checkouts.replace({ machineId: id, checkouts: inventory });
                yield* machines.recordRootStatuses({ machineId: id, roots });
                yield* machines.recordScan({ machineId: id, kind: "discovery", completedAt });
              },
              Effect.catchTag("MachineNotFound", () => Effect.void),
            ),
            Trash: ({ items }) => machines.recordTrash({ machineId: id, items }),
            Status: ({ changed, removedPaths, completedAt }) =>
              checkouts
                .apply({ machineId: id, changed, removedPaths })
                .pipe(
                  Effect.andThen(
                    machines.recordScan({ machineId: id, kind: "status", completedAt }),
                  ),
                ),
          });

          return yield* feed.invalidate;
        }).pipe(rpcStorage),
      ReportSessions: ({ counts }) =>
        CurrentMachine.use(({ id }) =>
          machines
            .recordCollectionCounts({ machineId: id, counts })
            .pipe(Effect.tap(({ changed }) => (changed ? tellOwner(id, "sessions") : Effect.void))),
        ).pipe(Effect.asVoid, rpcStorage),
      ReportLimits: ({ homes }) =>
        Effect.gen(function* () {
          const { id } = yield* CurrentMachine;

          const turn = yield* recordLimits({ machine: id, homes, online: yield* sessions.online });
          yield* tellOwner(id, "limits");

          return turn;
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(AuthSettingsStore, auth),
          rpcStorage,
        ),
      HistoryPositions: (payload) => CurrentMachine.use(({ id }) => history.positions(id, payload)),
      HistoryBatch: (payload) => CurrentMachine.use(({ id }) => history.append(id, payload)),
      HistoryActivity: (payload) =>
        CurrentMachine.use(({ id }) => history.saveActivity(id, payload)),
      Heartbeat: () => CurrentMachine.use(({ id }) => sessions.heartbeat(id)),
      Advertise: ({ capabilities }) =>
        CurrentMachine.use(({ id }) => sessions.advertise({ machineId: id, capabilities })),
      ReportUsage: ({ usage }) =>
        CurrentMachine.use(({ id }) =>
          machines.recordUsage({ machineId: id, usage }).pipe(Effect.andThen(feed.invalidate)),
        ).pipe(rpcStorage),
      ReportAction: ({ runId, update }) =>
        CurrentMachine.use(({ id }) => dispatcher.receive({ machineId: id, runId, update })).pipe(
          rpcStorage,
        ),
      ReportFolder: ({ requestId, outcome }) =>
        CurrentMachine.use(({ id }) => folders.answer({ machineId: id, requestId, outcome })),
      ReportInspection: ({ requestId, result }) =>
        CurrentMachine.use(({ id }) => inspections.answer({ machineId: id, requestId, result })),
      TargetVersion: () => Effect.succeed({ version: updates.targetVersion }),
      ReportUpdateFailure: ({ version, message }) =>
        CurrentMachine.use(({ id }) => updates.fail({ machineId: id, version, message })),
    };
  }),
);
