import { randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  Data,
  DateTime,
  Deferred,
  Effect,
  Layer,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { isDiskPast, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import {
  CopyScan,
  DiskMeasurement,
  DiskUse,
  DiskUseResult,
} from "@fleetfrog/protocol/domain/diskUse";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { AgentSessions, type OnlineAgent } from "../agents/agentSessions.ts";
import { traceJob } from "../hubTracing.ts";
import { JsonColumn } from "../persistence/database.ts";
import { DiskGrowth, diskGrowth, isNearlyFull } from "./diskGrowth.ts";

import type { DiskUseState } from "@fleetfrog/protocol/domain/diskUse";

import type { StorageError } from "../persistence/storageFailure.ts";

const maxRestarts = 2;
const day = 24 * 60 * 60 * 1000;
const recentEnough = { minutes: 15 };

type Attempt = Data.TaggedEnum<{
  Running: {
    readonly requestId: string;
    readonly sessionId: string;
    readonly startedAt: DateTime.Utc;
    readonly restarts: number;
    readonly automatic: boolean;
    readonly scan?: Deferred.Deferred<CopyScan>;
    readonly previous?: Attempt;
  };
  WaitingForIdle: { readonly restarts: number };
  Failed: { readonly message: string };
}>;
const Attempt = Data.taggedEnum<Attempt>();

type Attempts = ReadonlyMap<MachineId, Attempt>;

const wasMeasuredFor = (
  lowSince: DateTime.Utc,
  { measuredAt }: { readonly measuredAt: DateTime.Utc },
) => DateTime.isGreaterThanOrEqualTo(measuredAt, DateTime.subtract(lowSince, recentEnough));

const encodeDiskUse = Schema.encodeSync(JsonColumn(DiskUse));
const encodeGrowth = Schema.encodeSync(JsonColumn(DiskGrowth));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ measurement: JsonColumn(DiskUse), mayNameFolders: Schema.Boolean })),
);

const decodeKept = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      latest: JsonColumn(DiskUse),
      previous: Schema.NullOr(JsonColumn(DiskUse)),
    }),
  ),
);

const decodeGrowth = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machineId: MachineId,
      growth: JsonColumn(DiskGrowth),
      mayNameFolders: Schema.Boolean,
    }),
  ),
);

function measurementOf(attempt: Attempt | null) {
  return attempt === null
    ? DiskMeasurement.cases.Idle.make({})
    : Attempt.$match(attempt, {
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
    readonly measureCopies: (machineId: MachineId) => Effect.Effect<CopyScan>;
    readonly latest: (machineId: MachineId) => Effect.Effect<DiskUse | null, StorageError>;
    readonly growthSince: (
      lowSince: ReadonlyMap<MachineId, DateTime.Utc>,
    ) => Effect.Effect<ReadonlyMap<MachineId, DiskGrowth>, StorageError>;
    readonly measureSince: (
      machineId: MachineId,
      lowSince: DateTime.Utc,
    ) => Effect.Effect<void, StorageError>;
    readonly watch: (machineId: MachineId) => Stream.Stream<DiskUseState, StorageError>;
    readonly measure: (machineId: MachineId) => Effect.Effect<void>;
    readonly updateReadiness: (
      machineId: MachineId,
      ready: boolean,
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
      const measuredSince = new Map<MachineId, number>();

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

          if (attempt.previous) {
            return new Map(current).set(machineId, attempt.previous);
          }

          return problem === null
            ? without(current, machineId)
            : new Map(current).set(machineId, Attempt.Failed({ message: problem }));
        });

      const latest = Effect.fn("DiskUseMeasurements.latest")(function* (machineId: MachineId) {
        const [row] = yield* sql`select measurement_json as measurement,
            allows_repositories as "mayNameFolders"
          from disk_use join machines on machines.id = machine_id
          where machine_id = ${machineId}`.pipe(Effect.flatMap(decodeRows));

        if (row === undefined) {
          return null;
        }

        if (row.mayNameFolders) {
          return row.measurement;
        }

        const { largeItems: _named, ...measurement } = row.measurement;

        return { ...measurement, checkouts: [] };
      });

      const save = Effect.fnUntraced(function* (machineId: MachineId, use: DiskUse) {
        const [kept] = yield* sql`select measurement_json as latest,
          previous_measurement_json as previous from disk_use
          where machine_id = ${machineId}`.pipe(Effect.flatMap(decodeKept));

        const beforeItFilled =
          kept && isNearlyFull(kept.latest) ? (kept.previous ?? kept.latest) : kept?.latest;

        const growth = beforeItFilled && isNearlyFull(use) ? diskGrowth(beforeItFilled, use) : null;

        yield* sql`insert into disk_use ${sql.insert({
          machine_id: machineId,
          measurement_json: encodeDiskUse(use),
          previous_measurement_json: beforeItFilled ? encodeDiskUse(beforeItFilled) : null,
          growth_json: growth && encodeGrowth(growth),
        })} on conflict (machine_id) do update set
          measurement_json = excluded.measurement_json,
          previous_measurement_json = excluded.previous_measurement_json,
          growth_json = excluded.growth_json`;
      });

      const start = Effect.fnUntraced(function* (
        machineId: MachineId,
        session: OnlineAgent,
        { automatic, restarts }: { automatic: boolean; restarts: number },
        scan?: Deferred.Deferred<CopyScan>,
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

        if (!scan) {
          nextDaily.set(machineId, DateTime.toEpochMillis(startedAt) + day);
        }

        const previous = scan && (yield* SubscriptionRef.get(attempts)).get(machineId);
        yield* record(
          machineId,
          Attempt.Running({
            ...(previous && { previous }),
            requestId,
            sessionId: session.sessionId,
            restarts,
            startedAt,
            automatic,
            ...(scan && { scan }),
          }),
        );
        yield* sessions.send(
          machineId,
          HubCommand.cases.MeasureDiskUse.make({
            requestId,
            ...(scan && { repositoriesOnly: true }),
          }),
          session.since,
        );
      });

      const pauseDaily = (machineId: MachineId, attempt: Extract<Attempt, { _tag: "Running" }>) =>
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
              : Attempt.WaitingForIdle({ restarts: attempt.restarts + 1 });

          return new Map(current).set(machineId, next);
        });

      const applyReadiness = Effect.fnUntraced(
        function* (machineId: MachineId, session: OnlineAgent, ready: boolean) {
          if ((yield* sessions.online).get(machineId)?.sessionId !== session.sessionId) {
            return;
          }

          const attempt = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (attempt?._tag === "Running") {
            if (!ready && attempt.automatic && attempt.sessionId === session.sessionId) {
              yield* pauseDaily(machineId, attempt);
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
            yield* start(machineId, session, { automatic: true, restarts: attempt.restarts });
          } else if ((yield* Clock.currentTimeMillis) >= (nextDaily.get(machineId) ?? 0)) {
            yield* start(machineId, session, { automatic: true, restarts: 0 });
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

          if (attempt.scan) {
            yield* finish({ machineId, requestId: attempt.requestId }, null);
            yield* Deferred.succeed(
              attempt.scan,
              CopyScan.cases.Failed.make({ message: "The machine disconnected. Try again." }),
            );
          } else if (attempt.restarts >= maxRestarts) {
            yield* finish(
              { machineId, requestId: attempt.requestId },
              "Measurement stopped after two restarts. Try again when the connection is stable.",
            );
          } else if (session && attempt.automatic && session.capabilities.measuresDiskUse) {
            yield* pauseDaily(machineId, attempt);
          } else if (session) {
            yield* start(machineId, session, { automatic: false, restarts: attempt.restarts + 1 });
          }
        }
      }).pipe(Semaphore.withPermits(commands, 1));

      yield* sessions.changes.pipe(
        Stream.runForEach(() =>
          restartInterrupted.pipe(traceJob("DiskUseMeasurements.restartInterrupted")),
        ),
        Effect.forkScoped,
      );

      const stop = Effect.fn("DiskUseMeasurements.stop")(
        function* (machineId: MachineId, scan?: Deferred.Deferred<CopyScan>) {
          const attempt = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (scan && (attempt?._tag !== "Running" || attempt.scan !== scan)) {
            return;
          }

          if (attempt?._tag !== "Running") {
            yield* SubscriptionRef.update(attempts, (current) => without(current, machineId));

            return;
          }

          yield* finish({ machineId, requestId: attempt.requestId }, null);

          if (attempt.scan) {
            yield* Deferred.succeed(
              attempt.scan,
              CopyScan.cases.Failed.make({ message: "Stopped" }),
            );
          }

          const session = (yield* sessions.online).get(machineId);

          if (session?.sessionId === attempt.sessionId) {
            yield* sessions.send(
              machineId,
              HubCommand.cases.StopMeasuringDiskUse.make({}),
              session.since,
            );
          }
        },
        Semaphore.withPermits(commands, 1),
      );

      const startScan = Effect.fnUntraced(
        function* (machineId: MachineId) {
          const session = (yield* sessions.online).get(machineId);

          if (!session || !session.capabilities.measuresDiskUse) {
            return yield* Effect.fail(
              CopyScan.cases.Failed.make({ message: session ? "Update the agent" : "Offline" }),
            );
          }

          if ((yield* SubscriptionRef.get(attempts)).get(machineId)?._tag === "Running") {
            return yield* Effect.fail(
              CopyScan.cases.Failed.make({
                message:
                  "A measurement is running. Wait for it to finish or stop it on the Disk tab.",
              }),
            );
          }

          const scan = yield* Deferred.make<CopyScan>();
          yield* start(machineId, session, { automatic: false, restarts: 0 }, scan);

          return scan;
        },
        Semaphore.withPermits(commands, 1),
      );

      return {
        measureCopies: (machineId) =>
          Effect.acquireUseRelease(
            startScan(machineId),
            (scan) =>
              Deferred.await(scan).pipe(
                Effect.timeoutOrElse({
                  duration: "61 minutes",
                  orElse: () =>
                    Effect.succeed(
                      CopyScan.cases.Failed.make({
                        message: "The measurement took too long. Try again.",
                      }),
                    ),
                }),
              ),
            (scan) => stop(machineId, scan),
          ).pipe(
            Effect.catch(Effect.succeed),
            Effect.withSpan("DiskUseMeasurements.measureCopies"),
          ),
        latest,
        growthSince: Effect.fn("DiskUseMeasurements.growthSince")(function* (lowSince) {
          if (lowSince.size === 0) {
            return new Map();
          }

          const rows = yield* sql`select machine_id as "machineId", growth_json as growth,
              allows_repositories as "mayNameFolders"
            from disk_use join machines on machines.id = machine_id
            where growth_json is not null`.pipe(Effect.flatMap(decodeGrowth));

          return new Map(
            rows.flatMap(({ machineId, growth, mayNameFolders }) => {
              const since = lowSince.get(machineId);

              return since !== undefined &&
                wasMeasuredFor(since, growth) &&
                (mayNameFolders || growth.grew._tag !== "Item")
                ? [[machineId, growth] as const]
                : [];
            }),
          );
        }),
        measureSince: Effect.fn("DiskUseMeasurements.measureSince")(
          function* (machineId, lowSince) {
            const since = DateTime.toEpochMillis(lowSince);
            const session = (yield* sessions.online).get(machineId);

            if (
              measuredSince.get(machineId) === since ||
              !session?.capabilities.measuresDiskUse ||
              (yield* SubscriptionRef.get(attempts)).get(machineId)?._tag === "Running"
            ) {
              return;
            }

            const last = yield* latest(machineId);

            measuredSince.set(machineId, since);

            if (
              last === null ||
              !isDiskPast(nearlyFullDisk.starts, last.disk) ||
              !wasMeasuredFor(lowSince, last)
            ) {
              yield* start(machineId, session, { automatic: false, restarts: 0 });
            }
          },
          Semaphore.withPermits(commands, 1),
        ),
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

            yield* start(machineId, session, { automatic: false, restarts: 0 });
          },
          Semaphore.withPermits(commands, 1),
        ),
        updateReadiness: Effect.fn("DiskUseMeasurements.updateReadiness")(
          function* (machineId, ready) {
            const session = (yield* sessions.online).get(machineId);

            if (!session?.capabilities.measuresDiskUse) {
              return;
            }

            if (ready && !nextDaily.has(machineId)) {
              const last = yield* latest(machineId);

              if (last && !nextDaily.has(machineId)) {
                nextDaily.set(
                  machineId,
                  Math.min(
                    DateTime.toEpochMillis(last.measuredAt),
                    yield* Clock.currentTimeMillis,
                  ) + day,
                );
              }
            }

            yield* applyReadiness(machineId, session, ready);
          },
        ),
        stop,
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

          if (attempt.scan) {
            yield* finish(request, null);

            const answer =
              result._tag === "Failed"
                ? result
                : CopyScan.cases.Measured.make({
                    machineId,
                    measuredAt: result.use.measuredAt,
                    checkouts: result.use.checkouts,
                    incomplete: result.use.groups.some(
                      (group) => group.kind === "repositories" && group.incomplete,
                    ),
                  });

            yield* Deferred.succeed(attempt.scan, answer);

            return;
          }

          yield* DiskUseResult.match(result, {
            Failed: ({ message }) => finish(request, message),
            Measured: ({ use }) =>
              save(machineId, use).pipe(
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
