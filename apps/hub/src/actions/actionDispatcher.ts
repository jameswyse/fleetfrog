import { randomUUID } from "node:crypto";

import { Array as Arr, Context, DateTime, Effect, Layer, Queue, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand, type GitGuard } from "@fleetfrog/protocol/agent/rpcs";
import { Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { ActionOutcome, ActionUpdate, requestTier } from "@fleetfrog/protocol/domain/action";
import { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { SharedRecord } from "@fleetfrog/protocol/domain/sharedArchive";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { deletingArchiveSources } from "../agents/sharedArchives.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { traceJob } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { logStorageFailure, type StorageError } from "../persistence/storageFailure.ts";
import { planBatch } from "./planBatch.ts";

import type {
  MachineNotFound,
  NoCloneSource,
  NothingToRun,
  RepositoryNotFound,
  CancelTarget,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { ActionRequest } from "@fleetfrog/protocol/domain/action";
import type { Actor, BatchRequest } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { Role } from "@fleetfrog/protocol/domain/user";

import type { UnfinishedRun } from "../activity/activityStore.ts";

const encodeSharedRecord = Schema.encodeSync(Schema.fromJsonString(SharedRecord));

export class ActionDispatcher extends Context.Service<
  ActionDispatcher,
  {
    readonly start: (
      request: BatchRequest,
      requestedBy: Actor,
      client?: {
        readonly fleet: Fleet;
        readonly label: string | null;
        readonly checkRuns: Effect.Effect<
          (
            machineId: MachineId,
            path: string,
            repositoryKey: string | null,
            action: ActionRequest,
          ) => ActionOutcome | { readonly guard: GitGuard } | null,
          StorageError
        >;
      },
    ) => Effect.Effect<
      BatchId,
      StorageError | MachineNotFound | RepositoryNotFound | NothingToRun | NoCloneSource
    >;
    readonly cancel: (
      target: CancelTarget,
      role: Role,
    ) => Effect.Effect<void, StorageError | Forbidden>;
    readonly receive: (report: {
      readonly machineId: MachineId;
      readonly runId: RunId;
      readonly update: ActionUpdate;
    }) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/ActionDispatcher") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sessions = yield* AgentSessions;
      const store = yield* ActivityStore;
      const activity = yield* ActivityFeed;
      const fleet = yield* FleetFeed;

      const dispatched = new Map<
        RunId,
        { readonly machineId: MachineId; readonly sessionId?: string | null }
      >();

      const settle = (run: UnfinishedRun, outcome: ActionOutcome) =>
        DateTime.now.pipe(
          Effect.flatMap((at) =>
            store.markFinished({
              ...run,
              outcome,
              output: [],
              at,
            }),
          ),
        );

      yield* store.unfinished({ _tag: "All" }).pipe(
        Effect.flatMap((runs) =>
          Effect.forEach(runs, (run) => settle(run, ActionOutcome.cases.Interrupted.make({})), {
            discard: true,
          }),
        ),
      );

      const interruptLostRuns = Effect.gen(function* () {
        const online = yield* sessions.online;

        const lost = [...dispatched].filter(
          ([, { machineId, sessionId }]) =>
            sessionId === undefined || online.get(machineId)?.sessionId !== sessionId,
        );

        if (lost.length === 0) {
          return;
        }

        for (const [runId, { machineId, sessionId }] of lost) {
          yield* settle(
            { runId, machineId },
            sessionId === null
              ? ActionOutcome.cases.MachineOffline.make({})
              : ActionOutcome.cases.Interrupted.make({}),
          );
          dispatched.delete(runId);
        }

        yield* activity.invalidate;
      });

      const dispatchedBatches = yield* Queue.sliding<void>(1);
      yield* sessions.changes.pipe(
        Stream.merge(Stream.fromQueue(dispatchedBatches)),
        Stream.runForEach(() =>
          interruptLostRuns.pipe(traceJob("ActionDispatcher.interruptLostRuns")),
        ),
        (work) => repeatInBackground(work, "Ending lost actions"),
      );

      const lockedRuns = Effect.fnUntraced(function* (target: CancelTarget) {
        const id =
          target._tag === "Batch"
            ? sql`${target.batchId}`
            : sql`(select batch_id from action_runs where id = ${target.runId})`;

        yield* sql`select id from action_batches where id = ${id} for update`;

        return yield* store.unfinished(target);
      });

      return {
        start: Effect.fn("ActionDispatcher.start")(function* (request, requestedBy, client) {
          const plan = yield* planBatch(
            request,
            client?.fleet ?? (yield* fleet.current("admin")),
            client ? "client" : "dashboard",
          );

          const batchId = request._tag === "CleanUp" ? request.batchId : BatchId.make(randomUUID());
          const runs = Arr.map(plan.runs, (run) => ({ ...run, id: RunId.make(randomUUID()) }));

          const expected = new Map(
            client?.fleet.machines.flatMap(({ id, connection }) =>
              connection._tag === "Online" ? [[id, connection.since] as const] : [],
            ),
          );

          const dispatch = Effect.gen(function* () {
            const created = yield* store.createBatch({
              id: batchId,
              kind: plan.kind,
              scope: plan.scope,
              requestedAt: yield* DateTime.now,
              requestedBy,
              ...(client?.label && { clientLabel: client.label }),
              runs,
            });

            if (!created) {
              return;
            }

            const enqueue = Effect.gen(function* () {
              const pending = yield* lockedRuns({ _tag: "Batch", batchId });
              const queued = new Set(pending.map(({ runId }) => runId));
              const blocker = client ? yield* client.checkRuns : undefined;

              const deleting =
                plan.kind === "Purge" ? yield* deletingArchiveSources(sql) : undefined;

              for (const {
                id: runId,
                machineId,
                path,
                repositoryKey,
                request: action,
                cleanup,
                guard,
              } of runs) {
                if (!queued.has(runId)) {
                  continue;
                }

                if (
                  deleting?.(
                    machineId,
                    action._tag === "Purge" && action.target._tag === "Checkout" ? path : undefined,
                  )
                ) {
                  yield* settle(
                    { runId, machineId },
                    ActionOutcome.cases.Failed.make({
                      message: "A saved copy is being deleted. Try again when it finishes.",
                    }),
                  );
                  continue;
                }

                if (action._tag === "RestoreArchive" || action._tag === "DeleteArchive") {
                  const encoded = encodeSharedRecord(action.record);

                  const records =
                    yield* sql`select id from shared_archives where id = ${action.record.id} and record_json = ${encoded}
                      and (${action._tag === "DeleteArchive"} or deletion_run_id is null)`;

                  if (!records.length) {
                    yield* settle(
                      { runId, machineId },
                      ActionOutcome.cases.Failed.make({
                        message: "This copy is no longer available. Refresh the shared archive.",
                      }),
                    );
                    continue;
                  }

                  const busy =
                    yield* sql`select r.request_json::json ->> '_tag' as kind from action_runs r
                    join shared_archives a on a.id = ${action.record.id}
                    where r.status in ('Queued','Running') and r.id <> ${runId}
                    and (r.id = a.run_id
                      or (${action._tag === "DeleteArchive"} and r.request_json::json ->> '_tag' = 'Purge'
                        and (r.machine_id = a.source_machine_id
                          or (r.request_json::json -> 'target' ->> '_tag' = 'Checkout'
                            and r.path = ${action.record.originalPath}
                            and not exists (select 1 from machines where id = a.source_machine_id))))
                      or (r.request_json::json -> 'record' ->> 'id' = a.id
                        and (${action._tag === "DeleteArchive"} or r.request_json::json ->> '_tag' = 'DeleteArchive')))
                    limit 1`;

                  if (busy.length) {
                    yield* settle(
                      { runId, machineId },
                      ActionOutcome.cases.Failed.make({
                        message:
                          busy[0]?.kind === "Purge"
                            ? "Wait for Trash cleanup to finish, then try again."
                            : "Another machine is using this saved copy. Try again when it finishes.",
                      }),
                    );
                    continue;
                  }
                }

                const check = blocker?.(machineId, path, repositoryKey, action);

                if (check && "_tag" in check) {
                  yield* settle({ runId, machineId }, check);
                  continue;
                }

                const sessionId = yield* sessions.send(
                  machineId,
                  cleanup
                    ? HubCommand.cases.RunCleanup.make({
                        runId,
                        request: cleanup.request,
                        target: cleanup.target,
                      })
                    : HubCommand.cases.RunAction.make({
                        runId,
                        request: action,
                        ...(guard && { guard }),
                        ...check,
                      }),
                  expected.get(machineId),
                );

                dispatched.set(runId, { machineId, sessionId });
              }
            });

            yield* sql.afterCommit(
              enqueue.pipe(
                sql.withTransaction,
                Effect.catch((error) => {
                  for (const run of runs) {
                    if (run.outcome === null && !dispatched.has(run.id)) {
                      dispatched.set(run.id, { machineId: run.machineId });
                    }
                  }

                  return logStorageFailure(error);
                }),
                Effect.andThen(Queue.offer(dispatchedBatches, undefined)),
                Effect.andThen(activity.invalidate),
              ),
            );
          });

          yield* dispatch.pipe(Effect.uninterruptible);

          return batchId;
        }),
        cancel: Effect.fn("ActionDispatcher.cancel")(function* (target, role) {
          const runs = yield* lockedRuns(target);

          if (!runs.every(({ request }) => mayRun(role, requestTier(request)))) {
            return yield* new Forbidden();
          }

          for (const run of runs) {
            if (dispatched.has(run.runId)) {
              yield* sessions.send(
                run.machineId,
                HubCommand.cases.CancelAction.make({ runId: run.runId }),
              );
            } else {
              yield* settle(run, { _tag: "Cancelled" });
            }
          }

          return yield* sql.afterCommit(activity.invalidate);
        }, sql.withTransaction),
        receive: Effect.fn("ActionDispatcher.receive")(function* ({ machineId, runId, update }) {
          const run = { runId, machineId };

          const changed = yield* ActionUpdate.match(update, {
            Started: () =>
              DateTime.now.pipe(Effect.flatMap((at) => store.markStarted({ ...run, at }))),
            Progress: ({ line }) => store.markProgress({ ...run, line }),
            Finished: ({ outcome, output }) =>
              DateTime.now.pipe(
                Effect.flatMap((at) => store.markFinished({ ...run, outcome, output, at })),
                Effect.tap((finished) =>
                  Effect.sync(() => {
                    if (finished) {
                      dispatched.delete(runId);
                    }
                  }),
                ),
              ),
          });

          if (changed) {
            if (
              update._tag === "Finished" &&
              update.outcome._tag === "Succeeded" &&
              update.outcome.result._tag === "ArchiveDeleted"
            ) {
              yield* fleet.invalidate;
            }

            yield* activity.invalidate;
          }
        }),
      };
    }),
  );
}
