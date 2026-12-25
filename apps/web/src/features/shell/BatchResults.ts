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
  ChangedActiveBatches: { active: Schema.Array(ActionBatch) },
  ReadResult: { batch: ActionBatch, description: Schema.String },
  ResultNotNeeded: {},
  ChangedPage: {},
});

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

      return (input) =>
        hub
          .watch((client) => client.WatchBatch(input))
          .pipe(
            Stream.filter((result) => result._tag === "Ready" || !result.retrying),
            Stream.runHead,
            Effect.map((result) =>
              result._tag === "Some" &&
              result.value._tag === "Ready" &&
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

const startedBy = (userId: UserId | null, by: Actor) =>
  by === null ? userId === null : by.userId === userId && by.viaClient === undefined;

export const BatchResults = Html.component({
  name: "BatchResults",
  props: Schema.Struct({ route: AppRoute, userId: Schema.NullOr(UserId) }),
  model: Schema.Array(BatchId),
  message: Message,
  reads: { toasts: ToastProvider },
  queries: {
    runs: {
      query: LiveRuns,
      args: () => ({}),
      onChange: (runs) =>
        AsyncResult.isSuccess(runs)
          ? Message.ChangedActiveBatches({ active: runs.value.activeBatches })
          : undefined,
    },
  },
})
  .make({
    init: () => [],
    onPropsChange: ({ route }, previous) =>
      route === previous.route ? undefined : Message.ChangedPage(),
    update: {
      ChangedActiveBatches: ($, { active }) => {
        const own = active.filter(({ requestedBy }) => startedBy($.props.userId, requestedBy));
        const finished = $.model.filter((id) => !active.some((batch) => batch.id === id));

        return $.set(own.map(({ id }) => id)).run(
          ...finished.map((batchId) => ReadResult.make({ batchId })),
        );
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
