import { randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Queue,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import {
  HubCommand,
  heartbeatSeconds,
  heartbeatTimeoutSeconds,
} from "@fleetfrog/protocol/agent/rpcs";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { watchDatabase } from "../persistence/watchDatabase.ts";
import { IntegrationsStore } from "../settings/integrationsStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";

import type { Cause, Scope } from "effect";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export interface OnlineAgent {
  readonly since: DateTime.Utc;
  readonly sessionId: string;
  readonly capabilities: AgentCapabilities;
}

type Configuration = (typeof HubCommand.cases.Configure)["Type"];

const sameConfiguration = Schema.toEquivalence(HubCommand.cases.Configure);

interface Session {
  readonly id: string;
  readonly since: DateTime.Utc;
  capabilities: AgentCapabilities;
  readonly commands: Queue.Queue<HubCommand, Cause.Done>;
  lastHeartbeatAt: number;
  configuration: Configuration | null;
}

function sendConfiguration(session: Session, next: Configuration) {
  if (session.configuration !== null && sameConfiguration(session.configuration, next)) {
    return;
  }

  session.configuration = next;
  Queue.offerUnsafe(session.commands, next);
}

export class AgentSessions extends Context.Service<
  AgentSessions,
  {
    readonly online: SubscriptionRef.SubscriptionRef<ReadonlyMap<MachineId, OnlineAgent>>;
    readonly connect: (connection: {
      readonly machineId: MachineId;
      readonly capabilities: AgentCapabilities;
    }) => Effect.Effect<Stream.Stream<HubCommand>, never, Scope.Scope>;
    readonly advertise: (agent: {
      readonly machineId: MachineId;
      readonly capabilities: AgentCapabilities;
    }) => Effect.Effect<void>;
    readonly send: (machineId: MachineId, command: HubCommand) => Effect.Effect<string | null>;
    readonly reconfigure: (machineId: MachineId) => Effect.Effect<void>;
    readonly heartbeat: (machineId: MachineId) => Effect.Effect<void>;
    readonly refresh: (machineIds: ReadonlyArray<MachineId> | "all") => Effect.Effect<void>;
    readonly disconnect: (machineId: MachineId) => Effect.Effect<void>;
  }
>()("fleetfrog/AgentSessions") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const polling = yield* PollingStore;
      const integrations = yield* IntegrationsStore;
      const presence = yield* DashboardPresence;
      const sessions = new Map<MachineId, Session>();
      const online = yield* SubscriptionRef.make<ReadonlyMap<MachineId, OnlineAgent>>(new Map());

      const publishOnline = SubscriptionRef.update(
        online,
        () =>
          new Map(
            [...sessions].map(([machineId, session]) => [
              machineId,
              { since: session.since, sessionId: session.id, capabilities: session.capabilities },
            ]),
          ),
      );

      const configuration = Effect.fn("AgentSessions.configuration")(function* (
        machineId: MachineId,
      ) {
        const machine = yield* machines.find(machineId);
        const settings = yield* SubscriptionRef.get(polling.settings);
        const watching = (yield* SubscriptionRef.get(presence.watchers)) > 0;
        const { t3Code } = yield* SubscriptionRef.get(integrations.settings);

        return HubCommand.cases.Configure.make({
          discoveryRoots: machine.discoveryRoots,
          schedule: {
            statusSeconds: watching ? settings.watchingStatusSeconds : settings.idleStatusSeconds,
            discoverySeconds: settings.discoverySeconds,
            githubSeconds: settings.githubSeconds,
          },
          archiveFolder: machine.archiveFolder,
          t3Code: t3Code.enabled
            ? {
                discoverProjects: t3Code.discoverProjects,
                projectIcons: t3Code.projectAppearance,
              }
            : null,
        });
      });

      const endSession = (machineId: MachineId, session: Session) => {
        sessions.delete(machineId);

        return Queue.end(session.commands).pipe(Effect.andThen(publishOnline));
      };

      const disconnect = Effect.fn("AgentSessions.disconnect")(function* (machineId: MachineId) {
        const session = sessions.get(machineId);

        if (session !== undefined) {
          yield* endSession(machineId, session);
        }
      });

      const reconfiguring = yield* Semaphore.make(1);

      const reconfigure = Effect.fn("AgentSessions.reconfigure")(
        function* (machineId: MachineId) {
          if (!sessions.has(machineId)) {
            return;
          }

          const next = yield* configuration(machineId);
          const session = sessions.get(machineId);

          if (session !== undefined) {
            sendConfiguration(session, next);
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
          SubscriptionRef.changes(integrations.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(presence.watchers).pipe(
            Stream.map((count) => count > 0),
            Stream.changes,
            Stream.as(undefined),
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() =>
          Effect.forEach([...sessions.keys()], reconfigure, { discard: true }),
        ),
        watchDatabase,
      );

      const expireSilentAgents = Effect.gen(function* () {
        const cutoff = (yield* Clock.currentTimeMillis) - heartbeatTimeoutSeconds * 1000;
        const isSilent = (session: Session) => session.lastHeartbeatAt < cutoff;
        const silent = [...sessions].filter(([, session]) => isSilent(session));

        for (const [machineId, session] of silent) {
          if (sessions.get(machineId) !== session || !isSilent(session)) {
            continue;
          }

          yield* endSession(machineId, session);
          yield* Effect.logInfo("Agent stopped responding").pipe(
            Effect.annotateLogs({ machineId }),
          );
          yield* machines.recordSeen(machineId);
        }
      });

      yield* expireSilentAgents.pipe(
        Effect.delay(Duration.seconds(heartbeatSeconds)),
        Effect.forever,
        Effect.forkScoped,
      );

      return {
        online,
        connect: Effect.fn("AgentSessions.connect")(function* ({ machineId, capabilities }) {
          const session = yield* Effect.acquireRelease(
            Effect.gen(function* () {
              const since = yield* DateTime.now;

              const registered: Session = {
                id: randomUUID(),
                since,
                capabilities,
                commands: yield* Queue.unbounded<HubCommand, Cause.Done>(),
                lastHeartbeatAt: DateTime.toEpochMillis(since),
                configuration: null,
              };

              const replaced = sessions.get(machineId);
              sessions.set(machineId, registered);
              yield* publishOnline;

              if (replaced !== undefined) {
                yield* Queue.end(replaced.commands);
              }

              return registered;
            }),
            (registered) =>
              sessions.get(machineId) === registered
                ? endSession(machineId, registered).pipe(
                    Effect.andThen(machines.recordSeen(machineId)),
                  )
                : Queue.end(registered.commands).pipe(Effect.asVoid),
          );

          yield* reconfigure(machineId);

          return Stream.fromQueue(session.commands);
        }),
        reconfigure: (machineId) =>
          reconfigure(machineId).pipe(Effect.onError(() => Queue.offer(missedChanges, undefined))),
        advertise: Effect.fn("AgentSessions.advertise")(function* ({ machineId, capabilities }) {
          const session = sessions.get(machineId);

          if (session !== undefined) {
            session.capabilities = capabilities;
            yield* publishOnline;
          }
        }),
        send: Effect.fn("AgentSessions.send")(function* (machineId, command) {
          const session = sessions.get(machineId);

          if (session === undefined) {
            return null;
          }

          return (yield* Queue.offer(session.commands, command)) ? session.id : null;
        }),
        heartbeat: Effect.fnUntraced(function* (machineId) {
          const session = sessions.get(machineId);

          if (session !== undefined) {
            session.lastHeartbeatAt = yield* Clock.currentTimeMillis;
          }
        }),
        refresh: Effect.fn("AgentSessions.refresh")((machineIds) =>
          Effect.forEach(
            machineIds === "all"
              ? [...sessions.values()]
              : machineIds.flatMap((id) => sessions.get(id) ?? []),
            (session) => Queue.offer(session.commands, HubCommand.cases.Refresh.make({})),
            { discard: true },
          ),
        ),
        disconnect,
      };
    }),
  );
}
