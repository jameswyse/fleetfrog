import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { Spinner } from "#/ui/Button.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { isPlainClick } from "#/ui/plainClick.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { BatchId, type ActionBatch, type ActionRun } from "@fleetfrog/protocol/domain/activity";

import { describeActiveRun, describeBatch } from "../../actions/actionCopy.ts";
import { AuditLogTabs } from "./AuditLogTabs.ts";
import { BatchDetailPanel, showBatch } from "./BatchDetailPanel.ts";
import { BatchCancellation, RunCancellation, runLabels } from "./CancelButton.ts";
import { describeRequester } from "./eventCopy.ts";
import { RunCountChips } from "./RunCountChips.ts";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

const Message = UiSchema.TaggedEnum({ OpenedBatch: { id: BatchId } });

function runningBatch(
  h: Html.H<typeof Message.Type>,
  batch: ActionBatch,
  runs: readonly ActionRun[],
  labelFor: ReturnType<typeof runLabels>,
  href: string,
  machines: readonly PicturedMachine[],
) {
  const total = Object.values(batch.counts).reduce((sum, count) => sum + count, 0);
  const finished = total - batch.counts.Queued - batch.counts.Running;
  const titleId = `batch-${batch.id}`;

  const ordered = runs.toSorted(
    (left, right) => Number(right.state._tag === "Running") - Number(left.state._tag === "Running"),
  );

  return h.section
    .key(batch.id)
    .attr("aria-labelledby", titleId)
    .class("overflow-hidden rounded-xl border border-line bg-surface")
    .children(
      h.div.class("flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 max-xs:px-3").children(
        h.div.class("min-w-0 flex-1").children(
          h.h2
            .attr("id", titleId)
            .class("text-sm font-medium")
            .children(
              h.a
                .attr("href", href)
                .on(
                  "click",
                  (event) =>
                    isPlainClick(event) ? Message.OpenedBatch({ id: batch.id }) : undefined,
                  {
                    preventDefault: true,
                  },
                )
                .class("underline-offset-2 hover:underline")
                .children(describeBatch(batch)),
            ),
          h.div
            .class("mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-muted")
            .children(
              h.span.children(
                "Started ",
                RelativeTime(h, { key: batch.id, props: { at: batch.requestedAt } }),
                batch.requestedBy !== null && ` by ${describeRequester(batch)}`,
              ),
              RunCountChips(h, batch.counts),
            ),
        ),
        BatchCancellation(h, batch.id, runs),
      ),
      h.progress
        .attrs({
          "aria-labelledby": titleId,
          max: String(total),
          value: String(finished),
          "aria-valuetext": `${finished} of ${total} finished`,
        })
        .class(
          "block h-1 w-full appearance-none border-0 bg-line [&::-moz-progress-bar]:bg-sync [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-sync motion-safe:[&::-webkit-progress-value]:transition-[width]",
        ),
      h.ul.class("divide-y divide-line").children(
        ordered.map((run) => {
          const { subject, path } = labelFor(run);

          return h.li
            .key(run.id)
            .class(
              "flex min-h-11 items-center gap-x-3 gap-y-1 px-5 py-1.5 max-xs:px-3 text-sm max-sm:flex-wrap",
            )
            .children(
              run.state._tag === "Running"
                ? Spinner(h, "text-sync")
                : h.span
                    .attr("aria-hidden", "true")
                    .class("size-3 shrink-0 rounded-full border-2 border-line"),
              h.span
                .class(
                  "min-w-0 max-w-1/2 font-medium wrap-anywhere max-sm:max-w-none max-sm:flex-1",
                )
                .children(
                  run.repositoryName,
                  h.span.class("font-normal text-ink-muted").children(" on "),
                  MachineLabel(h, {
                    key: run.id,
                    id: run.machineId,
                    name: run.machineName,
                    machines,
                  }),
                  path !== null &&
                    h.span
                      .class("block font-mono text-xs font-normal break-all text-ink-muted")
                      .children(path),
                ),
              h.span
                .class(
                  "min-w-0 flex-1 truncate text-ink-muted max-sm:order-last max-sm:basis-full max-sm:ps-6",
                )
                .children(describeActiveRun(run)),
              RunCancellation(h, run, subject),
            );
        }),
      ),
    );
}

export const RunningPage = Html.component({
  name: "RunningPage",
  props: Schema.Struct({ route: AppRoute.subset(["Running"]) }),
  model: Schema.Null,
  message: Message,
  queries: { fleet: fleetQuery, runs: { query: LiveRuns, args: () => ({}) } },
}).make({
  init: () => null,
  update: { OpenedBatch: ($, { id }) => $.run(showBatch($.props.route, id)) },
  view: (h) => {
    const { route } = h.props;
    const { batch: _, ...filters } = route.search;
    const { fleet, runs } = h.queries;
    const loaded = AsyncResult.isSuccess(runs);
    const { activeBatches, active } = loaded ? runs.value : { activeBatches: [], active: [] };

    const labelFor = runLabels(active);

    return SidebarPage(h, {
      title: "Audit log",
      tabs: AuditLogTabs(h, { key: "views", props: { route } }),
      content: [
        !loaded && waitingForHub(h, fleet, "settings", "Hub"),
        loaded &&
          activeBatches.length === 0 &&
          h.div
            .class("rounded-xl border border-dashed border-line px-5 py-12 text-center text-sm")
            .children(
              h.p.class("font-medium").children("Nothing is running"),
              h.a
                .attr("href", AppRoute.AuditLog.href({ search: filters }))
                .class("mt-4 inline-block text-accent-text hover:underline")
                .children("Show history"),
            ),
        ...activeBatches.map((batch) =>
          runningBatch(
            h,
            batch,
            active.filter((run) => run.batchId === batch.id),
            labelFor,
            AppRoute.Running.href({ search: { ...filters, batch: batch.id } }),
            currentFleet(fleet)?.machines ?? [],
          ),
        ),
        BatchDetailPanel(h, route, currentFleet(h.queries.fleet)?.machines ?? []),
      ],
    });
  },
});
