import { randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  Data,
  DateTime,
  Effect,
  Layer,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { DiskMeasurement, DiskUse, DiskUseResult } from "@fleetfrog/protocol/domain/diskUse";

import { AgentSessions, type OnlineAgent } from "../agents/agentSessions.ts";
import { JsonColumn } from "../persistence/database.ts";

import type { DiskUseState } from "@fleetfrog/protocol/domain/diskUse";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { StorageError } from "../persistence/storageFailure.ts";

const maxRestarts = 2;
const day = 24 * 60 * 60 * 1000;

type Mode = "manual" | "daily" | "refresh";

type Attempt = Data.TaggedEnum<{
  Running: {
    readonly requestId: string;
    readonly sessionId: string;
    readonly startedAt: DateTime.Utc;
    readonly restarts: number;
    readonly mode: Mode;
  };
  Measured: { readonly sessionId: string; readonly restarts: number };
  WaitingForIdle: { readonly restarts: number };
  Failed: { readonly message: string };
}>;
const Attempt = Data.taggedEnum<Attempt>();

type Attempts = ReadonlyMap<MachineId, Attempt>;

const encodeDiskUse = Schema.encodeSync(JsonColumn(DiskUse));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ measurement: JsonColumn(DiskUse) })),
);

function measurementOf(attempt: Attempt | null) {
  return attempt === null
    ? DiskMeasurement.cases.Idle.make({})
    : Attempt.$match(attempt, {
        Measured: () => DiskMeasurement.cases.Idle.make({}),
        WaitingForIdle: () => DiskMeasurement.cases.Idle.make({}),
        Running: ({ startedAt }) => DiskMeasurement.cases.Measuring.make({ startedAt }),
        Failed: ({ message }) => DiskMeasurement.cases.Failed.make({ message }),
      });
}

function without(attempts: Attempts, machineId: MachineId): Attempts {
  return new Map([...attempts].filter(([id]) => id !== machineId));
}

export class DiskUseMeasurements extends Context.Service<
  DiskUseMeasurements,
  {
    readonly watch: (machineId: MachineId) => Stream.Stream<DiskUseState, StorageError>;
    readonly measure: (machineId: MachineId) => Effect.Effect<void>;
    readonly updateReadiness: (
      machineId: MachineId,
      ready: boolean,
      changed?: boolean,
    ) => Effect.Effect<void, StorageError>;
    readonly stop: (machineId: MachineId) => Effect.Effect<void>;
    readonly receive: (report: {
      readonly machineId: MachineId;
      readonly requestId: string;
      readonly result: DiskUseResult;
    }) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/DiskUseMeasurements") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sessions = yield* AgentSessions;
      const attempts = yield* SubscriptionRef.make<Attempts>(new Map());

      const commands = yield* Semaphore.make(1);
      const nextDaily = new Map<MachineId, number>();

      const record = (machineId: MachineId, attempt: Attempt) =>
        SubscriptionRef.update(attempts, (current) => new Map(current).set(machineId, attempt));

      const finish = (
        { machineId, requestId }: { readonly machineId: MachineId; readonly requestId: string },
        problem: string | null,
      ) =>
        SubscriptionRef.update(attempts, (current) => {
          const attempt = current.get(machineId);

          if (attempt?._tag !== "Running" || attempt.requestId !== requestId) {
            return current;
          }

          return problem === null
            ? new Map(current).set(
                machineId,
                Attempt.Measured({ sessionId: attempt.sessionId, restarts: 0 }),
              )
            : new Map(current).set(machineId, Attempt.Failed({ message: problem }));
        });

      const latest = Effect.fn("DiskUseMeasurements.latest")(function* (machineId: MachineId) {
        const [row] = yield* sql`select measurement_json as measurement from disk_use
          where machine_id = ${machineId}`.pipe(Effect.flatMap(decodeRows));

        return row?.measurement ?? null;
      });

      const start = Effect.fnUntraced(function* (
        machineId: MachineId,
        session: OnlineAgent,
        { mode, restarts }: { mode: Mode; restarts: number },
      ) {
        if (!session.capabilities.measuresDiskUse) {
          yield* record(
            machineId,
            Attempt.Failed({
              message: "Measurement stopped because that agent version couldn't measure disk use.",
            }),
          );

          return;
        }

        const requestId = randomUUID();
        const startedAt = yield* DateTime.now;

        if (mode !== "refresh") {
          nextDaily.set(machineId, DateTime.toEpochMillis(startedAt) + day);
        }

        yield* record(
          machineId,
          Attempt.Running({
            requestId,
            sessionId: session.sessionId,
            restarts,
            startedAt,
            mode,
          }),
        );
        yield* sessions.send(
          machineId,
          HubCommand.cases.MeasureDiskUse.make({
            requestId,
            ...(mode === "refresh" && { refresh: true }),
          }),
          session.since,
        );
      });

      const pauseBackground = (
        machineId: MachineId,
        attempt: Extract<Attempt, { _tag: "Running" }>,
      ) =>
        SubscriptionRef.update(attempts, (current) => {
          if (current.get(machineId) !== attempt) {
            return current;
          }

          const next =
            attempt.restarts >= maxRestarts
              ? Attempt.Failed({
                  message:
                    "Measurement stopped after two restarts. Try again when the machine is idle and plugged in.",
                })
              : attempt.mode === "refresh"
                ? Attempt.Measured({ sessionId: attempt.sessionId, restarts: attempt.restarts + 1 })
                : Attempt.WaitingForIdle({ restarts: attempt.restarts + 1 });

          return new Map(current).set(machineId, next);
        });

      const applyReadiness = Effect.fnUntraced(
        function* (machineId: MachineId, session: OnlineAgent, ready: boolean, changed: boolean) {
          if ((yield* sessions.online).get(machineId)?.sessionId !== session.sessionId) {
            return;
          }

          const attempt = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (attempt?._tag === "Running") {
            if (!ready && attempt.mode !== "manual" && attempt.sessionId === session.sessionId) {
              yield* pauseBackground(machineId, attempt);
              yield* sessions.send(
                machineId,
                HubCommand.cases.StopMeasuringDiskUse.make({}),
                session.since,
              );
            }

            return;
          }

          if (!ready) {
            return;
          }

          if (attempt?._tag === "WaitingForIdle") {
            yield* start(machineId, session, { mode: "daily", restarts: attempt.restarts });
          } else if ((yield* Clock.currentTimeMillis) >= (nextDaily.get(machineId) ?? 0)) {
            yield* start(machineId, session, { mode: "daily", restarts: 0 });
          } else if (
            changed &&
            attempt?._tag === "Measured" &&
            attempt.sessionId === session.sessionId
          ) {
            yield* start(machineId, session, { mode: "refresh", restarts: attempt.restarts });
          }
        },
        Semaphore.withPermits(commands, 1),
      );

      const restartInterrupted = Effect.gen(function* () {
        const online = yield* sessions.online;

        for (const [machineId, attempt] of yield* SubscriptionRef.get(attempts)) {
          const session = online.get(machineId);

          if (attempt._tag !== "Running" || session?.sessionId === attempt.sessionId) {
            continue;
          }

          if (attempt.mode === "refresh") {
            yield* pauseBackground(machineId, attempt);
          } else if (attempt.restarts >= maxRestarts) {
            yield* finish(
              { machineId, requestId: attempt.requestId },
              "Measurement stopped after two restarts. Try again when the connection is stable.",
            );
          } else if (session && attempt.mode !== "manual" && session.capabilities.measuresDiskUse) {
            yield* pauseBackground(machineId, attempt);
          } else if (session) {
            yield* start(machineId, session, { mode: "manual", restarts: attempt.restarts + 1 });
          }
        }
      }).pipe(Semaphore.withPermits(commands, 1));

      yield* sessions.changes.pipe(
        Stream.runForEach(() => restartInterrupted),
        Effect.forkScoped,
      );

      return {
        watch: (machineId) =>
          SubscriptionRef.changes(attempts).pipe(
            Stream.map((current) => current.get(machineId) ?? null),
            Stream.changes,
            Stream.mapEffect((attempt) =>
              Effect.map(latest(machineId), (found) => ({
                latest: found,
                measurement: measurementOf(attempt),
              })),
            ),
            Stream.withSpan("DiskUseMeasurements.watch"),
          ),
        measure: Effect.fn("DiskUseMeasurements.measure")(
          function* (machineId) {
            if ((yield* SubscriptionRef.get(attempts)).get(machineId)?._tag === "Running") {
              return;
            }

            const session = (yield* sessions.online).get(machineId);

            if (!session) {
              yield* record(
                machineId,
                Attempt.Failed({
                  message: "The machine is offline. Try again when it reconnects.",
                }),
              );

              return;
            }

            yield* start(machineId, session, { mode: "manual", restarts: 0 });
          },
          Semaphore.withPermits(commands, 1),
        ),
        updateReadiness: Effect.fn("DiskUseMeasurements.updateReadiness")(function* (
          machineId,
          ready,
          changed = false,
        ) {
          const session = (yield* sessions.online).get(machineId);

          if (!session?.capabilities.measuresDiskUse) {
            return;
          }

          if (ready && !nextDaily.has(machineId)) {
            const last = yield* latest(machineId);

            if (last && !nextDaily.has(machineId)) {
              nextDaily.set(
                machineId,
                Math.min(DateTime.toEpochMillis(last.measuredAt), yield* Clock.currentTimeMillis) +
                  day,
              );
            }
          }

          yield* applyReadiness(machineId, session, ready, changed);
        }),
        stop: Effect.fn("DiskUseMeasurements.stop")(
          function* (machineId) {
            const previous = yield* SubscriptionRef.getAndUpdate(attempts, (current) =>
              without(current, machineId),
            );

            const attempt = previous.get(machineId);
            const session = (yield* sessions.online).get(machineId);

            if (attempt?._tag === "Running" && session?.sessionId === attempt.sessionId) {
              yield* sessions.send(
                machineId,
                HubCommand.cases.StopMeasuringDiskUse.make({}),
                session.since,
              );
            }
          },
          Semaphore.withPermits(commands, 1),
        ),
        receive: Effect.fn("DiskUseMeasurements.receive")(function* ({
          machineId,
          requestId,
          result,
        }) {
          const attempt = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (
            attempt?._tag !== "Running" ||
            attempt.requestId !== requestId ||
            (yield* sessions.online).get(machineId)?.sessionId !== attempt.sessionId
          ) {
            return;
          }

          const request = { machineId, requestId };

          yield* DiskUseResult.match(result, {
            Failed: ({ message }) => finish(request, message),
            Measured: ({ use }) =>
              sql`insert into disk_use ${sql.insert({
                machine_id: machineId,
                measurement_json: encodeDiskUse(use),
              })} on conflict (machine_id) do update set measurement_json = excluded.measurement_json`.pipe(
                Effect.andThen(SubscriptionRef.get(attempts)),
                Effect.filterOrFail(
                  (current) => current.get(machineId) === attempt,
                  () => ({ _tag: "Superseded" as const }),
                ),
                sql.withTransaction,
                Effect.catchTag("Superseded", () => Effect.void),
                Effect.tapError(() =>
                  finish(request, "The hub couldn't save the measurement. Try again."),
                ),
                Effect.andThen(finish(request, null)),
              ),
          });
        }),
      };
    }),
  );
}
