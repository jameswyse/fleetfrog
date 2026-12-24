import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { Hub, LiveRuns } from "#/rpc/Hub.ts";
import { ActionBatch, BatchId, type Actor } from "@fleetfrog/protocol/domain/activity";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { describeBatch, describeCounts } from "../actions/actionCopy.ts";
import { isFiltered } from "../settings/auditLog/auditLogFilter.ts";

const Message = UiSchema.TaggedEnum({
  ChangedActiveBatches: { active: Schema.Array(ActionBatch) },
  ReadResult: { batch: ActionBatch },
  FailedToReadResult: {},
  ChangedPage: {},
});

class ReadResult extends Command.Service<ReadResult>()("web/ReadBatchResult", {
  args: { batchId: BatchId },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .watch((client) => client.WatchBatch(input))
          .pipe(
            Stream.filter((result) => result._tag === "Ready" || !result.retrying),
            Stream.runHead,
            Effect.map((result) =>
              result._tag === "Some" && result.value._tag === "Ready"
                ? Message.ReadResult({ batch: result.value.value.batch })
                : Message.FailedToReadResult(),
            ),
          ),
    ),
  );
}

const startedBy = (userId: UserId | null, by: Actor) =>
  by === null ? userId === null : by.userId === userId && by.viaClient === undefined;

const Started = Schema.Struct({ id: BatchId, page: Schema.String });

function showsResult(route: AppRoute, { id, page }: typeof Started.Type) {
  if (route._tag !== "Running" && route._tag !== "AuditLog") {
    return AppRoute.printPath(route) === page;
  }

  const listsEverything =
    route._tag === "AuditLog" && !isFiltered(route.search) && route.search.before === undefined;

  return listsEverything || route.search.batch === id;
}

export const BatchResults = Html.component({
  name: "BatchResults",
  props: Schema.Struct({ route: AppRoute, userId: Schema.NullOr(UserId) }),
  model: Schema.Array(Started),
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
        const { route, userId } = $.props;
        const page = AppRoute.printPath(route);
        const isActive = ({ id }: { readonly id: BatchId }) => active.some((b) => b.id === id);
        const finished = $.model.filter((started) => !isActive(started));

        const added = active.filter(
          ({ id, requestedBy }) =>
            startedBy(userId, requestedBy) && !$.model.some((started) => started.id === id),
        );

        return $.set([...$.model.filter(isActive), ...added.map(({ id }) => ({ id, page }))]).run(
          ...finished
            .filter((started) => !showsResult(route, started))
            .map(({ id }) => ReadResult.make({ batchId: id })),
        );
      },
      ReadResult: ($, { batch }) => {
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
            description: describeCounts(batch.counts),
            type: problem ? "problem" : "done",
            ...(problem && { timeout: 0 }),
          },
        });
      },
      FailedToReadResult: ($) => $.model,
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
