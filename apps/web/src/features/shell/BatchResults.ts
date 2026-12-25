import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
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
  ChangedRuns: { active: Schema.Array(ActionBatch), latest: Schema.Array(BatchId) },
  ReadResult: { batch: ActionBatch, description: Schema.String },
  ResultNotNeeded: {},
  ChangedPage: {},
});

const startedBy = (userId: UserId | null, by: Actor) =>
  by === null ? userId === null : by.userId === userId && by.viaClient === undefined;

class ReadResult extends Command.Service<ReadResult>()("web/ReadBatchResult", {
  args: { batchId: BatchId, userId: Schema.NullOr(UserId) },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const isShown = yield* IsResultShown;

      const isOnPage = ({ batch, runs }: BatchDetail) =>
        isShown(batch.id) || (runs.length > 0 && runs.every(({ run }) => isShown(run.id)));

      return ({ batchId, userId }) =>
        hub
          .watch((client) => client.WatchBatch({ batchId }))
          .pipe(
            Stream.filter((result) => result._tag === "Ready" || !result.retrying),
            Stream.runHead,
            Effect.map((result) =>
              result._tag === "Some" &&
              result.value._tag === "Ready" &&
              startedBy(userId, result.value.value.batch.requestedBy) &&
              !isOnPage(result.value.value)
                ? Message.ReadResult({
                    batch: result.value.value.batch,
                    description: describeBatchResult(result.value.value),
                  })
                : Message.ResultNotNeeded(),
            ),
          );
    }),
  );
}

export const BatchResults = Html.component({
  name: "BatchResults",
  props: Schema.Struct({ route: AppRoute, userId: Schema.NullOr(UserId) }),
  model: Schema.NullOr(Schema.Struct({ own: Schema.Array(BatchId), known: Schema.Array(BatchId) })),
  message: Message,
  reads: { toasts: ToastProvider },
  queries: {
    runs: {
      query: LiveRuns,
      args: () => ({}),
      onChange: (runs) =>
        AsyncResult.isSuccess(runs)
          ? Message.ChangedRuns({
              active: runs.value.activeBatches,
              latest: [...new Set(runs.value.latest.map(({ batchId }) => batchId))],
            })
          : undefined,
    },
  },
})
  .make({
    init: () => null,
    onPropsChange: ({ route }, previous) =>
      route === previous.route ? undefined : Message.ChangedPage(),
    update: {
      ChangedRuns: ($, { active, latest }) => {
        const { userId } = $.props;
        const running = new Set(active.map(({ id }) => id));
        const known = new Set($.model?.known);
        const own = active.filter(({ requestedBy }) => startedBy(userId, requestedBy));

        const finished =
          $.model === null
            ? []
            : [...$.model.own, ...latest.filter((id) => !known.has(id))].filter(
                (id) => !running.has(id),
              );

        return $.set({
          own: own.map(({ id }) => id),
          known: [...running, ...latest],
        }).run(...finished.map((batchId) => ReadResult.make({ batchId, userId })));
      },
      ReadResult: ($, { batch, description }) => {
        const { Failed, Interrupted, Succeeded, Cancelled } = batch.counts;
        const failed = Failed + Interrupted > 0;

        if (Cancelled > 0 && !failed) {
          return $.model;
        }

        const problem = failed || Succeeded === 0;

        return $.send(ToastProvider, {
          _tag: "RequestedAdd",
          toast: {
            id: batch.id,
            title: describeBatch(batch),
            description,
            type: problem ? "problem" : "done",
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
