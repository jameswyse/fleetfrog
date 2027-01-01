import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { Hub, LiveRuns } from "#/rpc/Hub.ts";
import {
  ActionBatch,
  BatchId,
  type Actor,
  type BatchDetail,
} from "@fleetfrog/protocol/domain/activity";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { describeBatch, describeBatchResult } from "../actions/actionCopy.ts";
import { IsResultShown, SeenResults } from "../actions/shownResult.ts";

const Message = UiSchema.TaggedEnum({
  ChangedRuns: { active: Schema.Array(ActionBatch) },
  StartedBatch: { batchId: BatchId },
  ReadResult: { batch: ActionBatch, description: Schema.String },
  ResultNotNeeded: {},
  ChangedPage: {},
});

const startedBy = (userId: UserId | null, by: Actor) =>
  by === null
    ? userId === null
    : "userId" in by && by.userId === userId && by.viaClient === undefined;

class ReadResult extends Command.Service<ReadResult>()("web/ReadBatchResult", {
  args: { batchId: BatchId },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const isShown = yield* IsResultShown;
      const seen = yield* SeenResults;

      const wasShown = ({ batch, runs }: BatchDetail) =>
        seen.has(batch.id) ||
        isShown(batch.id) ||
        (runs.length > 0 && runs.every(({ run }) => isShown(run.id)));

      return ({ batchId }) =>
        hub.runs.pipe(
          Stream.map(({ activeBatches }) => activeBatches.some(({ id }) => id === batchId)),
          Stream.changes,
          Stream.switchMap((listedAsRunning) =>
            listedAsRunning ? Stream.empty : hub.watch((client) => client.WatchBatch({ batchId })),
          ),
          Stream.filter((result) =>
            result._tag === "Ready" ? result.value.batch.finishedAt !== null : !result.retrying,
          ),
          Stream.runHead,
          Effect.map((result) => {
            if (result._tag === "None" || result.value._tag === "Failed") {
              return Message.ResultNotNeeded();
            }

            const detail = result.value.value;

            return wasShown(detail)
              ? Message.ResultNotNeeded()
              : Message.ReadResult({
                  batch: detail.batch,
                  description: describeBatchResult(detail),
                });
          }),
        );
    }),
  );
}

const startedBatches = Subscription.make(
  "startedBatches",
  Stream.unwrap(Effect.map(Hub, (hub) => hub.startedBatches)).pipe(
    Stream.map((batchId) => Message.StartedBatch({ batchId })),
  ),
);

function follow(
  { followed }: { readonly followed: ReadonlyArray<BatchId> },
  batches: ReadonlyArray<BatchId>,
) {
  const unfollowed = batches.filter((id) => !followed.includes(id));

  return {
    followed: [...followed, ...unfollowed],
    started: unfollowed.map((batchId) => ReadResult.make({ batchId })),
  };
}

export const BatchResults = Html.component({
  name: "BatchResults",
  props: Schema.Struct({ route: AppRoute, userId: Schema.NullOr(UserId) }),
  model: Schema.Struct({ followed: Schema.Array(BatchId) }),
  message: Message,
  reads: { toasts: ToastProvider },
  queries: {
    runs: {
      query: LiveRuns,
      args: () => ({}),
      onChange: (runs) =>
        AsyncResult.isSuccess(runs)
          ? Message.ChangedRuns({ active: runs.value.activeBatches })
          : undefined,
    },
  },
})
  .make({
    init: () => ({ followed: [] }),
    subscriptions: () => [startedBatches],
    onPropsChange: ({ route }, previous) =>
      route === previous.route ? undefined : Message.ChangedPage(),
    update: {
      ChangedRuns: ($, { active }) => {
        const own = active.filter(({ requestedBy }) => startedBy($.props.userId, requestedBy));

        const { followed, started } = follow(
          $.model,
          own.map(({ id }) => id),
        );

        return $.set({ followed }).run(...started);
      },
      StartedBatch: ($, { batchId }) => {
        const { followed, started } = follow($.model, [batchId]);

        return $.set({ followed }).run(...started);
      },
      ReadResult: ($, { batch, description }) => {
        const { Failed, Interrupted, Succeeded, Cancelled } = batch.counts;
        const problem = Failed + Interrupted > 0 || Succeeded + Cancelled === 0;
        const finished = Succeeded > 0 ? "done" : "cancelled";

        return $.send(ToastProvider, {
          _tag: "RequestedAdd",
          toast: {
            id: batch.id,
            title: describeBatch(batch),
            description,
            type: problem ? "problem" : finished,
            ...(problem && { timeout: 0 }),
          },
        });
      },
      ResultNotNeeded: ($) => $.model,
      ChangedPage: ($) => {
        const { route } = $.props;

        return (route._tag === "AuditLog" || route._tag === "Running") &&
          route.search.batch !== undefined
          ? $.send(ToastProvider, { _tag: "RequestedClose", id: route.search.batch })
          : $.model;
      },
    },
    view: (h) => h.text(""),
  })
  .pipe(Component.provide(ReadResult.layer));
