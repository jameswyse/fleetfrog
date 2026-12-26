import { randomUUID } from "node:crypto";

import { Context, Data, DateTime, Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { DiskMeasurement, DiskUse, DiskUseResult } from "@fleetfrog/protocol/domain/diskUse";

import { AgentSessions } from "../agents/agentSessions.ts";
import { JsonColumn } from "../persistence/database.ts";

import type { DiskUseState } from "@fleetfrog/protocol/domain/diskUse";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { StorageError } from "../persistence/storageFailure.ts";

type Attempt = Data.TaggedEnum<{
  Running: {
    readonly requestId: string;
    readonly sessionId: string;
    readonly startedAt: DateTime.Utc;
  };
  Failed: { readonly message: string };
}>;
const Attempt = Data.taggedEnum<Attempt>();

type Attempts = ReadonlyMap<MachineId, Attempt>;

const disconnected = "Measurement stopped. Try again when the machine reconnects.";

const encodeDiskUse = Schema.encodeSync(JsonColumn(DiskUse));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ measurement: JsonColumn(DiskUse) })),
);

function measurementOf(attempt: Attempt | null) {
  return attempt === null
    ? DiskMeasurement.cases.Idle.make({})
    : Attempt.$match(attempt, {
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
            ? without(current, machineId)
            : new Map(current).set(machineId, Attempt.Failed({ message: problem }));
        });

      const latest = Effect.fn("DiskUseMeasurements.latest")(function* (machineId: MachineId) {
        const [row] = yield* sql`select measurement_json as measurement from disk_use
          where machine_id = ${machineId}`.pipe(Effect.flatMap(decodeRows));

        return row?.measurement ?? null;
      });

      yield* sessions.changes.pipe(
        Stream.runForEach((online) =>
          SubscriptionRef.update(attempts, (current) => {
            const lost = [...current].filter(
              ([machineId, attempt]) =>
                attempt._tag === "Running" &&
                online.get(machineId)?.sessionId !== attempt.sessionId,
            );

            return lost.length === 0
              ? current
              : new Map([
                  ...current,
                  ...lost.map(
                    ([machineId]) =>
                      [
                        machineId,
                        Attempt.Failed({
                          message: disconnected,
                        }),
                      ] as const,
                  ),
                ]);
          }),
        ),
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
        measure: Effect.fn("DiskUseMeasurements.measure")(function* (machineId) {
          const session = (yield* sessions.online).get(machineId);
          const running = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (running?._tag === "Running") {
            return;
          }

          if (session?.capabilities.measuresDiskUse !== true) {
            yield* record(
              machineId,
              Attempt.Failed({ message: "The machine is offline. Try again when it reconnects." }),
            );

            return;
          }

          const requestId = randomUUID();

          yield* record(
            machineId,
            Attempt.Running({
              requestId,
              sessionId: session.sessionId,
              startedAt: yield* DateTime.now,
            }),
          );

          const reached = yield* sessions.send(
            machineId,
            HubCommand.cases.MeasureDiskUse.make({ requestId }),
          );

          if (reached !== session.sessionId) {
            yield* finish({ machineId, requestId }, disconnected);
          }
        }),
        stop: Effect.fn("DiskUseMeasurements.stop")(function* (machineId) {
          yield* SubscriptionRef.update(attempts, (current) => without(current, machineId));
          yield* sessions.send(machineId, HubCommand.cases.StopMeasuringDiskUse.make({}));
        }),
        receive: Effect.fn("DiskUseMeasurements.receive")(function* ({
          machineId,
          requestId,
          result,
        }) {
          const attempt = (yield* SubscriptionRef.get(attempts)).get(machineId);

          if (attempt?._tag !== "Running" || attempt.requestId !== requestId) {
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
