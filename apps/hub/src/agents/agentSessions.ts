import { randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";

import {
  HubCommand,
  heartbeatSeconds,
  heartbeatTimeoutSeconds,
} from "@fleetfrog/protocol/agent/rpcs";
import { supportedHistoryTools } from "@fleetfrog/protocol/domain/action";
import { LimitTool } from "@fleetfrog/protocol/domain/limits";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { traceJob } from "../hubTracing.ts";
import { reportsContainers } from "../machines/containers.ts";
import { LiveUsage, liveUsageSeconds } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { searchedFolders } from "../machines/searchedFolders.ts";
import { AgentCertificate } from "../pairing/agentCertificate.ts";
import { outliveFailures, repeatInBackground } from "../persistence/repeatInBackground.ts";
import { logStorageFailure, type StorageError } from "../persistence/storageFailure.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { decompressedMessageLimit } from "./agentSerialization.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { Cause, Scope } from "effect";
import type { Rpc } from "effect/rpc";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { AgentSettingsResult } from "@fleetfrog/protocol/domain/agentSettings";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

interface UsageReport {
  receivedAt?: number;
}

export interface OnlineAgent {
  readonly since: DateTime.Utc;
  readonly lastHeartbeatAt: number;
  readonly usageReport?: Readonly<UsageReport>;
  readonly sessionId: string;
  readonly capabilities: AgentCapabilities;
}

type Configuration = (typeof HubCommand.cases.Configure)["Type"];

const sameConfiguration = Schema.toEquivalence(HubCommand.cases.Configure);

interface Session extends OnlineAgent {
  readonly commands: Queue.Queue<HubCommand, Cause.Done>;
  lastHeartbeatAt: number;
  readonly usageReport: UsageReport;
  configuration: Configuration | null;
}

const shortestUnpacedStatusSeconds = 30;

function sendConfiguration(
  session: Session,
  configuration: Configuration,
  watched: boolean,
  watchingContainers: boolean,
) {
  const supported = supportedHistoryTools(session.capabilities);

  const next = {
    ...Struct.omit(configuration, ["watchingContainers"]),
    ...(reportsContainers(session.capabilities) && { watchingContainers }),
    collectSessions: configuration.collectSessions.filter((tool) => supported.includes(tool)),
    limitTools: configuration.limitTools.filter((tool) => supported.includes(tool)),
    schedule: {
      ...Struct.omit(configuration.schedule, ["liveUsageSeconds"]),
      statusSeconds:
        session.capabilities.pacesGitStatus === true
          ? configuration.schedule.statusSeconds
          : Math.max(configuration.schedule.statusSeconds, shortestUnpacedStatusSeconds),
      ...(watched && session.capabilities.reportsLiveUsage === true && { liveUsageSeconds }),
    },
  };

  if (session.configuration !== null && sameConfiguration(session.configuration, next)) {
    return;
  }

  session.configuration = next;
  Queue.offerUnsafe(session.commands, next);
}

export class AgentSessions extends Context.Service<
  AgentSessions,
  {
    readonly settings: ReturnType<typeof makeAgentQueries<AgentSettingsResult | null>>;
    readonly online: Effect.Effect<ReadonlyMap<MachineId, OnlineAgent>>;
    readonly changes: Stream.Stream<ReadonlyMap<MachineId, OnlineAgent>>;
    readonly connect: (connection: {
      readonly client?: Rpc.ServerClient;
      readonly machineId: MachineId;
      readonly capabilities: AgentCapabilities;
    }) => Effect.Effect<Stream.Stream<HubCommand>, StorageError, Scope.Scope>;
    readonly advertise: (agent: {
      readonly machineId: MachineId;
      readonly capabilities: AgentCapabilities;
    }) => Effect.Effect<void>;
    readonly send: (
      machineId: MachineId,
      command: HubCommand,
      expectedSince?: DateTime.Utc,
    ) => Effect.Effect<string | null>;
    readonly reconfigure: (machineId: MachineId) => Effect.Effect<void>;
    readonly receivedUsage: (machineId: MachineId, client: Rpc.ServerClient) => Effect.Effect<void>;
    readonly heartbeat: (machineId: MachineId) => Effect.Effect<void>;
    readonly refresh: (machineIds: ReadonlyArray<MachineId> | "all") => Effect.Effect<void>;
    readonly disconnect: (machineId: MachineId) => Effect.Effect<void>;
  }
>()("fleetfrog/AgentSessions") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const polling = yield* PollingStore;
      const presence = yield* DashboardPresence;
      const liveUsage = yield* LiveUsage;
      const { tls } = yield* AgentCertificate;
      const sessions = yield* SubscriptionRef.make<ReadonlyMap<MachineId, Session>>(new Map());
      const online = SubscriptionRef.get(sessions);

      const reports = new WeakMap<Rpc.ServerClient, Map<MachineId, UsageReport>>();

      function usageReport(client: Rpc.ServerClient, machineId: MachineId) {
        const byMachine = reports.get(client) ?? new Map<MachineId, UsageReport>();
        const report: UsageReport = byMachine.get(machineId) ?? {};

        byMachine.set(machineId, report);
        reports.set(client, byMachine);

        return report;
      }

      const publishChanges = SubscriptionRef.update(sessions, (current) => current);

      const recordSeen = (machineId: MachineId) =>
        machines
          .recordSeen(machineId)
          .pipe(Effect.andThen(publishChanges), Effect.catch(logStorageFailure));

      const configuration = Effect.fn("AgentSessions.configuration")(function* (
        machineId: MachineId,
      ) {
        const machine = yield* machines.find(machineId);
        const settings = yield* SubscriptionRef.get(polling.settings);
        const watching = (yield* SubscriptionRef.get(presence.watchers)) > 0;

        return HubCommand.cases.Configure.make({
          ...searchedFolders(machine),
          schedule: {
            statusSeconds: watching ? settings.watchingStatusSeconds : settings.idleStatusSeconds,
            discoverySeconds: settings.discoverySeconds,
            githubSeconds: settings.githubSeconds,
            dashboardVisible: watching,
          },
          collectSessions: machine.sessionCollection.flatMap(({ tool, enabled }) =>
            enabled && machine.features.sessions ? [tool] : [],
          ),
          limitTools: LimitTool.literals,
          decompressedMessageLimit,
          readsT3Threads: true,
          savesSessionTitles: true,
          recordsCodingAgents: true,
          ...(tls && { postQuantumFingerprint: tls.mlDsa.fingerprint }),
        });
      });

      const endSession = (machineId: MachineId, matches: (session: Session) => boolean) =>
        SubscriptionRef.modifySome(sessions, (current) => {
          const session = current.get(machineId);

          if (!session || !matches(session)) {
            return [undefined, Option.none()];
          }

          const next = new Map(current);
          next.delete(machineId);

          return [session, Option.some(next)];
        }).pipe(
          Effect.flatMap((session) =>
            session ? Queue.end(session.commands).pipe(Effect.as(true)) : Effect.succeed(false),
          ),
          Effect.uninterruptible,
        );

      const disconnect = Effect.fn("AgentSessions.disconnect")((machineId: MachineId) =>
        endSession(machineId, () => true).pipe(Effect.asVoid),
      );

      const reconfiguring = yield* Semaphore.make(1);

      const containersWatched = Effect.map(
        SubscriptionRef.get(presence.containers.watchers),
        (count) => count > 0,
      );

      const readingsWatched = Effect.map(
        SubscriptionRef.get(liveUsage.watchers),
        (count) => count > 0,
      );

      const reconfigure = Effect.fn("AgentSessions.reconfigure")(
        function* (machineId: MachineId) {
          if (!(yield* online).has(machineId)) {
            return;
          }

          const next = yield* configuration(machineId);
          const session = (yield* online).get(machineId);

          if (session !== undefined) {
            sendConfiguration(session, next, yield* readingsWatched, yield* containersWatched);
          }
        },
        (effect, machineId) =>
          effect.pipe(
            Effect.catchTag("MachineNotFound", () => disconnect(machineId)),
            Semaphore.withPermits(reconfiguring, 1),
          ),
      );

      const missedChanges = yield* Queue.sliding<void>(1);
      yield* Stream.mergeAll(
        [
          Stream.fromQueue(missedChanges),
          SubscriptionRef.changes(polling.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(presence.watchers).pipe(
            Stream.map((count) => count > 0),
            Stream.changes,
            Stream.as(undefined),
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() =>
          online.pipe(
            Effect.flatMap((current) =>
              Effect.forEach(current.keys(), reconfigure, { discard: true }),
            ),
            traceJob("AgentSessions.reconfigure"),
          ),
        ),
        (work) => repeatInBackground(work, "Sending settings to agents"),
      );

      const followWatchedMachines = Effect.gen(function* () {
        const watched = yield* readingsWatched;
        const containers = yield* containersWatched;

        for (const session of (yield* online).values()) {
          if (session.configuration !== null) {
            sendConfiguration(session, session.configuration, watched, containers);
          }
        }
      }).pipe(Semaphore.withPermits(reconfiguring, 1));

      yield* Stream.merge(
        SubscriptionRef.changes(liveUsage.watchers).pipe(
          Stream.map((n) => n > 0),
          Stream.changes,
        ),
        SubscriptionRef.changes(presence.containers.watchers).pipe(
          Stream.map((n) => n > 0),
          Stream.changes,
        ),
      ).pipe(
        Stream.runForEach(() =>
          followWatchedMachines.pipe(traceJob("AgentSessions.followWatchedMachines")),
        ),
        Effect.forkScoped,
      );

      const expireSilentAgents = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const cutoff = now - heartbeatTimeoutSeconds * 1000;
        const usageCutoff = now - Duration.toMillis(Duration.minutes(2));
        const isSilent = (session: Session) => session.lastHeartbeatAt < cutoff;

        for (const [machineId, session] of yield* online) {
          if (
            session.usageReport.receivedAt !== undefined &&
            session.usageReport.receivedAt < usageCutoff
          ) {
            delete session.usageReport.receivedAt;
            yield* publishChanges;
          }

          if (
            !isSilent(session) ||
            !(yield* endSession(
              machineId,
              (current) => current.sessionId === session.sessionId && isSilent(current),
            ))
          ) {
            continue;
          }

          yield* Effect.logInfo("Agent stopped responding").pipe(
            Effect.annotateLogs({ machineId }),
          );
          yield* recordSeen(machineId);
        }
      });

      yield* outliveFailures(expireSilentAgents, "Disconnecting silent agents").pipe(
        Effect.delay(Duration.seconds(heartbeatSeconds)),
        Effect.forever,
        Effect.forkScoped,
      );

      return {
        settings: makeAgentQueries<AgentSettingsResult | null>({
          onTimeout: () => null,
          timeout: "15 seconds",
          unanswered: (problem) => ({ problem, folders: null }),
        }),
        online,
        changes: SubscriptionRef.changes(sessions),
        connect: Effect.fn("AgentSessions.connect")(function* ({
          machineId,
          capabilities,
          client,
        }) {
          const session = yield* Effect.acquireRelease(
            Effect.gen(function* () {
              yield* liveUsage.reset(machineId);
              const since = yield* DateTime.now;

              const registered: Session = {
                sessionId: randomUUID(),
                usageReport: client ? usageReport(client, machineId) : {},
                since,
                capabilities,
                commands: yield* Queue.unbounded<HubCommand, Cause.Done>(),
                lastHeartbeatAt: DateTime.toEpochMillis(since),
                configuration: null,
              };

              const previous = yield* SubscriptionRef.getAndUpdate(sessions, (current) =>
                new Map(current).set(machineId, registered),
              );

              const replaced = previous.get(machineId);

              if (replaced !== undefined) {
                yield* Queue.end(replaced.commands);
              }

              return registered;
            }),
            (registered) =>
              endSession(machineId, (current) => current.sessionId === registered.sessionId).pipe(
                Effect.flatMap((ended) => (ended ? recordSeen(machineId) : Effect.void)),
              ),
          );

          yield* reconfigure(machineId);

          return Stream.fromQueue(session.commands);
        }),
        reconfigure: (machineId) =>
          reconfigure(machineId).pipe(
            Effect.catch((error) =>
              logStorageFailure(error).pipe(
                Effect.andThen(Queue.offer(missedChanges, undefined)),
                Effect.asVoid,
              ),
            ),
          ),
        advertise: Effect.fn("AgentSessions.advertise")(({ machineId, capabilities }) =>
          SubscriptionRef.updateSome(sessions, (current) => {
            const session = current.get(machineId);

            return session
              ? Option.some(
                  new Map(current).set(machineId, {
                    ...session,
                    capabilities: {
                      ...Struct.omit(session.capabilities, [
                        "menuBarVisible",
                        "settings",
                        "permissions",
                      ]),
                      ...Struct.pick(capabilities, [
                        "settings",
                        "allowedTiers",
                        "permissions",
                        "policyReadable",
                        "menuBarVisible",
                      ]),
                    },
                  }),
                )
              : Option.none();
          }).pipe(Effect.andThen(followWatchedMachines)),
        ),
        send: Effect.fn("AgentSessions.send")(function* (machineId, command, expectedSince) {
          const session = (yield* online).get(machineId);

          if (
            session === undefined ||
            (expectedSince !== undefined && session.since !== expectedSince) ||
            ((command._tag === "MeasurePackageCaches" ||
              command._tag === "StopMeasuringPackageCaches" ||
              command._tag === "CleanPackageCache") &&
              session.capabilities.cleansPackageCaches !== true) ||
            (command._tag === "RunCleanup" &&
              (session.capabilities.checksCleanup !== true ||
                ((command.request._tag === "ClearRebuildable" ||
                  command.request._tag === "RemoveWorktree") &&
                  !session.capabilities.clearsRebuildable))) ||
            (command._tag === "RunAction" &&
              command.request._tag === "FastForward" &&
              session.capabilities.fastForwardsBranches !== true) ||
            (command._tag === "RunAction" &&
              command.guard !== undefined &&
              (session.capabilities.checksGitState !== true ||
                (command.request._tag === "Discard" &&
                  session.capabilities.checksDiscard !== true)))
          ) {
            return null;
          }

          return (yield* Queue.offer(session.commands, command)) ? session.sessionId : null;
        }),
        receivedUsage: Effect.fnUntraced(function* (machineId, client) {
          usageReport(client, machineId).receivedAt = yield* Clock.currentTimeMillis;
        }),
        heartbeat: Effect.fnUntraced(function* (machineId) {
          const session = (yield* online).get(machineId);

          if (session !== undefined) {
            session.lastHeartbeatAt = yield* Clock.currentTimeMillis;
          }
        }),
        refresh: Effect.fn("AgentSessions.refresh")(function* (machineIds) {
          const current = yield* online;
          yield* Effect.forEach(
            machineIds === "all"
              ? current.values()
              : machineIds.flatMap((id) => current.get(id) ?? []),
            (session) => Queue.offer(session.commands, HubCommand.cases.Refresh.make({})),
            { discard: true },
          );
        }),
        disconnect,
      };
    }),
  );
}
