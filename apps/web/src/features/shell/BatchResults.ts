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
import { IsResultShown } from "../actions/shownResult.ts";

const Message = UiSchema.TaggedEnum({
  ChangedRuns: { active: Schema.Array(ActionBatch) },
  StartedBatch: { batchId: BatchId },
  StillRunning: { batchId: BatchId },
  ReadResult: { batch: ActionBatch, description: Schema.String },
  ResultNotNeeded: {},
  ChangedPage: {},
});

const startedBy = (userId: UserId | null, by: Actor) =>
  by === null ? userId === null : by.userId === userId && by.viaClient === undefined;

class ReadResult extends Command.Service<ReadResult>()("web/ReadBatchResult", {
  args: { batchId: BatchId },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const isShown = yield* IsResultShown;

      const isOnPage = ({ batch, runs }: BatchDetail) =>
        isShown(batch.id) || (runs.length > 0 && runs.every(({ run }) => isShown(run.id)));

      return ({ batchId }) =>
        hub
          .watch((client) => client.WatchBatch({ batchId }))
          .pipe(
            Stream.filter((result) => result._tag === "Ready" || !result.retrying),
            Stream.runHead,
            Effect.map((result) => {
              if (result._tag === "None" || result.value._tag === "Failed") {
                return Message.ResultNotNeeded();
              }

              const detail = result.value.value;

              if (detail.batch.finishedAt === null) {
                return Message.StillRunning({ batchId });
              }

              return isOnPage(detail)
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

export const BatchResults = Html.component({
  name: "BatchResults",
  props: Schema.Struct({ route: AppRoute, userId: Schema.NullOr(UserId) }),
  model: Schema.Struct({ awaited: Schema.Array(BatchId) }),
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
    init: () => ({ awaited: [] }),
    subscriptions: () => [startedBatches],
    onPropsChange: ({ route }, previous) =>
      route === previous.route ? undefined : Message.ChangedPage(),
    update: {
      ChangedRuns: ($, { active }) => {
        const { userId } = $.props;
        const running = new Set(active.map(({ id }) => id));
        const own = active.filter(({ requestedBy }) => startedBy(userId, requestedBy));
        const ended = $.model.awaited.filter((id) => !running.has(id));

        return $.set({ awaited: own.map(({ id }) => id) }).run(
          ...ended.map((batchId) => ReadResult.make({ batchId })),
        );
      },
      StartedBatch: ($, { batchId }) => $.run(ReadResult.make({ batchId })),
      StillRunning: ($, { batchId }) =>
        $.model.awaited.includes(batchId)
          ? $.model
          : $.set({ awaited: [...$.model.awaited, batchId] }),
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
