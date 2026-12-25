import { randomUUID } from "node:crypto";

import { Array as Arr, Context, DateTime, Effect, Layer, Queue, Stream } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { ActionOutcome, ActionUpdate, requestTier } from "@fleetfrog/protocol/domain/action";
import { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { ActivityFeed } from "../activity/activityFeed.ts";
import { ActivityStore } from "../activity/activityStore.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { planBatch } from "./planBatch.ts";

import type {
  MachineNotFound,
  NoCloneSource,
  NothingToRun,
  RepositoryNotFound,
  CancelTarget,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { Actor, BatchRequest } from "@fleetfrog/protocol/domain/activity";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { Role } from "@fleetfrog/protocol/domain/user";

import type { UnfinishedRun } from "../activity/activityStore.ts";
import type { StorageError } from "../persistence/storageFailure.ts";

export class ActionDispatcher extends Context.Service<
  ActionDispatcher,
  {
    readonly start: (
      request: BatchRequest,
      requestedBy: Actor,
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
      const sessions = yield* AgentSessions;
      const store = yield* ActivityStore;
      const activity = yield* ActivityFeed;
      const fleet = yield* FleetFeed;

      const dispatched = new Map<
        RunId,
        { readonly machineId: MachineId; readonly sessionId: string | null }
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
          ([, { machineId, sessionId }]) => online.get(machineId)?.sessionId !== sessionId,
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
        Stream.runForEach(() => interruptLostRuns),
        (work) => repeatInBackground(work, "Ending lost actions"),
      );

      return {
        start: Effect.fn("ActionDispatcher.start")(function* (request, requestedBy) {
          const plan = yield* planBatch(request, yield* fleet.current("admin"));
          const batchId = BatchId.make(randomUUID());
          const runs = Arr.map(plan.runs, (run) => ({ ...run, id: RunId.make(randomUUID()) }));

          const dispatch = Effect.gen(function* () {
            yield* store.createBatch({
              id: batchId,
              kind: plan.kind,
              scope: plan.scope,
              requestedAt: yield* DateTime.now,
              requestedBy,
              runs,
            });

            for (const run of runs) {
              if (run.outcome !== null) {
                continue;
              }

              const sessionId = yield* sessions.send(
                run.machineId,
                HubCommand.cases.RunAction.make({ runId: run.id, request: run.request }),
              );

              dispatched.set(run.id, { machineId: run.machineId, sessionId });
            }

            yield* Queue.offer(dispatchedBatches, undefined);
            yield* activity.invalidate;
          });

          yield* dispatch.pipe(Effect.uninterruptible);

          return batchId;
        }),
        cancel: Effect.fn("ActionDispatcher.cancel")(function* (target, role) {
          const runs =
            target._tag === "Batch"
              ? yield* store.unfinished({ _tag: "Batch", batchId: target.batchId })
              : (yield* store.unfinished({ _tag: "All" })).filter(
                  ({ runId }) => runId === target.runId,
                );

          if (!runs.every(({ request }) => mayRun(role, requestTier(request)))) {
            return yield* new Forbidden();
          }

          return yield* Effect.forEach(
            runs,
            ({ runId, machineId }) =>
              sessions.send(machineId, HubCommand.cases.CancelAction.make({ runId })),
            { discard: true },
          );
        }),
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
            yield* activity.invalidate;
          }
        }),
      };
    }),
  );
}
