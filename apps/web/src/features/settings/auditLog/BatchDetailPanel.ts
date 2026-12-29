import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { ClosePanel, closePanel } from "#/ui/closePanel.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import {
  BatchId,
  type ActionRun,
  type BatchDetail,
  type RunDetail,
} from "@fleetfrog/protocol/domain/activity";

import { describeBatch, describeCounts } from "../../actions/actionCopy.ts";
import { RunStateText } from "../../actions/RunStateText.ts";
import { showsResult } from "../../actions/shownResult.ts";
import { BatchCancellation, RunCancellation, runLabels } from "./CancelButton.ts";
import { describeRequester } from "./eventCopy.ts";
import { LiveBatch } from "./liveActivity.ts";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

const statusOrder = {
  Failed: 0,
  Interrupted: 1,
  Running: 2,
  Queued: 3,
  Skipped: 4,
  Cancelled: 5,
  MachineOffline: 6,
  Succeeded: 7,
} as const;

function rank(run: ActionRun) {
  return statusOrder[run.state._tag === "Finished" ? run.state.outcome._tag : run.state._tag];
}

function runItem<M>(
  h: Html.H<M>,
  { run, output }: RunDetail,
  subject: string,
  machines: readonly PicturedMachine[],
) {
  return h.li
    .key(run.id)
    .class("border-t border-line py-3 first:border-t-0 first:pt-0")
    .children(
      h.div.class("flex flex-wrap items-start justify-between gap-x-4 gap-y-1").children(
        h.div.class("min-w-0").children(
          h.p.class("font-medium").children(
            run.repositoryName,
            h.span.class("font-normal text-ink-muted").children(" on "),
            MachineLabel(h, {
              key: run.id,
              id: run.machineId,
              name: run.machineName,
              machines,
            }),
          ),
          h.p.class("font-mono text-[0.8125rem] break-all text-ink-muted").children(run.path),
        ),
        RunCancellation(h, run, subject),
      ),
      h.p.class("mt-1 text-sm").children(RunStateText(h, { run })),
      output.length > 0 &&
        h.details
          .class("mt-2")
          .children(
            h.summary.class("cursor-pointer text-sm text-ink-muted").children("Git output"),
            h.pre
              .attrs({ tabindex: "0", role: "region", "aria-label": "Git output" })
              .class(
                "mt-2 max-h-64 overflow-auto rounded-md bg-canvas px-3 py-2 font-mono text-xs whitespace-pre-wrap",
              )
              .children(output.join("\n")),
          ),
    );
}

export function batchDetails<M>(
  h: Html.H<M>,
  { batch, runs }: BatchDetail,
  machines: readonly PicturedMachine[],
) {
  const actions = runs.map(({ run }) => run);
  const labelFor = runLabels(actions);

  return h.div
    .attrs(showsResult(batch.id))
    .class("space-y-4")
    .children(
      h.div
        .class("flex flex-wrap items-center justify-between gap-3 text-sm")
        .children(
          h.p
            .class("text-ink-muted")
            .children(
              "Started ",
              RelativeTime(h, { key: batch.id, props: { at: batch.requestedAt } }),
              batch.requestedBy !== null && ` by ${describeRequester(batch)}`,
              " · ",
              describeCounts(batch.counts),
            ),
          BatchCancellation(h, batch.id, actions),
        ),
      h.ul.children(
        runs
          .toSorted((a, b) => rank(a.run) - rank(b.run))
          .map((detail) => runItem(h, detail, labelFor(detail.run).subject, machines)),
      ),
    );
}

export function showBatch(
  route: Extract<AppRoute, { _tag: "AuditLog" | "Running" }>,
  batch: BatchId,
) {
  return Router.patchSearch(AppRoute, route, { batch }, { history: "push" }).pipe(Command.asNoop);
}

const Message = UiSchema.TaggedEnum({ Closed: {} });

const Panel = Html.component({
  name: "BatchDetailPanel",
  props: Schema.Struct({
    route: AppRoute.subset(["AuditLog", "Running"]),
    batchId: BatchId,
    machines: MachineIcons.success,
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    detail: { query: LiveBatch, args: ({ props }) => ({ batchId: props.batchId }) },
  },
})
  .make({
    init: () => null,
    update: {
      Closed: ($) => {
        const { route } = $.props;
        const { batch: _, ...search } = route.search;

        return $.run(closePanel({ ...route, search }));
      },
    },
    view: (h) => {
      const { detail } = h.queries;
      const state = AsyncResult.isSuccess(detail) ? detail.value : null;

      return Dialog(h, {
        key: "detail",
        open: true,
        title: state?._tag === "Ready" ? describeBatch(state.value.batch) : "Action",
        placement: "side",
        onClose: Message.Closed(),
        content: [
          state === null
            ? PanelLoading(h, "Loading this action…")
            : state._tag === "Failed"
              ? h.p.attr("role", "alert").class("text-sm text-danger").children(state.message)
              : batchDetails(h, state.value, h.props.machines),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveBatch.layer, ClosePanel.layer]));

export function BatchDetailPanel<M>(
  h: Html.H<M>,
  route: Extract<AppRoute, { _tag: "AuditLog" | "Running" }>,
  machines: readonly PicturedMachine[],
) {
  const batchId = route.search.batch;

  return batchId !== undefined && Panel(h, { key: batchId, props: { route, batchId, machines } });
}
