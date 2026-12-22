import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { formatDuration } from "#/ui/formatDuration.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { activityLimit, activityPageSize } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  ActivityFilter,
  activityRetentionDays,
  HubEvent,
  type ActionBatch,
  type ActivityEntry,
} from "@fleetfrog/protocol/domain/activity";

import { describeBatch, describeEvent } from "../actions/actionCopy.ts";
import { BatchDetailPanel } from "./BatchDetailPanel.ts";
import { LiveActivity } from "./liveActivity.ts";
import { RunCountChips } from "./RunCountChips.ts";

function eventMachine(event: HubEvent) {
  return HubEvent.match(event, {
    MachinePaired: ({ machineName }) => machineName,
    MachineRemoved: ({ machineName }) => machineName,
    MachineRenamed: ({ to }) => to,
    DiscoveryRootsChanged: ({ machineName }) => machineName,
    RepositoryFolderCreated: ({ machineName }) => machineName,
    PollingChanged: () => "",
    IntegrationsChanged: () => "",
    CleanupChanged: () => "",
    ArchiveFolderChanged: ({ machineName }) => machineName,
  });
}

const cellClass = "px-4 py-3 align-top max-md:px-3";
const actionClass = `${cellClass} text-start max-md:wrap-anywhere`;
const hiddenOnPhone = "max-md:hidden";
const timeClass = `${cellClass} text-ink-muted md:whitespace-nowrap`;

function batchRow<M>(
  h: Html.H<M>,
  batch: ActionBatch,
  route: Extract<AppRoute, { _tag: "Activity" }>,
) {
  const open = route.search.batch === batch.id;

  return h.tr
    .key(batch.id)
    .class(`relative cursor-pointer hover:bg-surface-raised ${open ? "bg-surface-raised" : ""}`)
    .children(
      h.td
        .class(timeClass)
        .children(RelativeTime(h, { key: batch.id, props: { at: batch.requestedAt } })),
      h.th
        .attr("scope", "row")
        .class(`${actionClass} font-medium`)
        .children(
          h.a
            .attr("href", AppRoute.Activity.href({ search: { ...route.search, batch: batch.id } }))
            .class("underline-offset-2 after:absolute after:inset-0 hover:underline")
            .children(describeBatch(batch)),
          batch.requestedBy !== null &&
            h.span
              .class("block text-sm font-normal text-ink-muted")
              .children(`by ${batch.requestedBy.name}`),
        ),
      h.td
        .class(`${cellClass} text-ink-muted ${hiddenOnPhone}`)
        .children(batch.machineNames.join(", ")),
      h.td.class(cellClass).children(RunCountChips(h, batch.counts)),
      h.td
        .class(
          `${cellClass} text-end whitespace-nowrap text-ink-muted tabular-nums ${hiddenOnPhone}`,
        )
        .children(
          batch.finishedAt === null
            ? h.span
                .class("inline-flex items-center gap-1.5 text-sync")
                .children(Spinner(h), "Running")
            : formatDuration(
                DateTime.toEpochMillis(batch.finishedAt) -
                  DateTime.toEpochMillis(batch.requestedAt),
              ),
        ),
    );
}

function eventRow<M>(
  h: Html.H<M>,
  entry: Extract<ActivityEntry, { _tag: "Event" }>,
  index: number,
) {
  const key = `${entry.event._tag}:${entry.at.epochMilliseconds}:${index}`;

  return h.tr.key(key).children(
    h.td.class(timeClass).children(RelativeTime(h, { key, props: { at: entry.at } })),
    h.th
      .attr("scope", "row")
      .class(`${actionClass} font-normal`)
      .children(
        describeEvent(entry.event),
        entry.by !== null &&
          h.span.class("block text-sm text-ink-muted").children(`by ${entry.by.name}`),
      ),
    h.td.class(`${cellClass} text-ink-muted ${hiddenOnPhone}`).children(eventMachine(entry.event)),
    h.td.class(cellClass),
    h.td.class(`${cellClass} ${hiddenOnPhone}`),
  );
}

const Message = UiSchema.TaggedEnum({ RequestedOlder: {}, ClearedFilters: {} });

export const HistoryPage = Html.component({
  name: "HistoryPage",
  props: Schema.Struct({ route: AppRoute.subset(["Activity"]) }),
  model: Schema.Int,
  message: Message,
  queries: {
    page: {
      query: LiveActivity,
      dropPrevious: true,
      args: ({ props, model }) => {
        const { machines, repositories, outcomes } = props.route.search;

        const filter = {
          machineIds: machines ?? [],
          repositoryKeys: repositories ?? [],
          outcomes: outcomes ?? [],
        };

        return Schema.is(ActivityFilter)(filter) ? { filter, limit: model } : undefined;
      },
    },
  },
})
  .make({
    init: () => activityPageSize,
    update: {
      RequestedOlder: ($) => Math.min($.model + activityPageSize, activityLimit),
      ClearedFilters: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machines: undefined,
            repositories: undefined,
            outcomes: undefined,
          }).pipe(Command.asNoop),
        ),
    },
    view: (h, limit) => {
      const { route } = h.props;
      const { machines = [], repositories = [], outcomes = [] } = route.search;
      const filtered = machines.length + repositories.length + outcomes.length > 0;
      const { page } = h.queries;
      const state = AsyncResult.isSuccess(page) ? page.value : null;
      const oversized = AsyncResult.isInitial(page) && !page.waiting;

      const clearFilters = Button(h, {
        className: "mt-4",
        onPress: Message.ClearedFilters(),
      }).children("Clear filters");

      const heading = (text: string, className = "text-start") =>
        h.th
          .attr("scope", "col")
          .class(`px-4 py-2.5 font-medium max-md:px-3 ${className}`)
          .children(text);

      return SidebarPage(h, {
        title: "History",
        action: h.p
          .class("text-sm text-ink-muted")
          .children(`The last ${activityRetentionDays} days, newest first`),
        content: [
          oversized &&
            h.div
              .class("py-12 text-center text-sm")
              .children(
                h.p
                  .attr("role", "alert")
                  .class("text-danger")
                  .children("Too many filters selected. Choose fewer items or clear the filters."),
                clearFilters,
              ),
          state === null &&
            !oversized &&
            h.p.class("py-12 text-center text-sm text-ink-muted").children("Loading…"),
          state?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-12 text-center text-sm text-danger")
              .children(state.message),
          state?._tag === "Ready" &&
            state.value.entries.length === 0 &&
            h.div
              .class("rounded-xl border border-dashed border-line px-5 py-12 text-center text-sm")
              .children(
                h.p
                  .class("font-medium")
                  .children(filtered ? "Nothing matches these filters" : "No activity yet"),
                filtered
                  ? clearFilters
                  : h.p
                      .class("mt-1 text-ink-muted")
                      .children(
                        "Fetches, pulls, clones and changes to machines or settings appear here.",
                      ),
              ),
          state?._tag === "Ready" &&
            state.value.entries.length > 0 &&
            h.div.children(
              h.div
                .class("relative overflow-x-auto rounded-xl border border-line bg-surface")
                .children(
                  h.table
                    .class("w-full text-sm md:min-w-2xl")
                    .children(
                      h.caption
                        .class("sr-only")
                        .children(
                          "Activity, newest first. Open an action to see each of its runs.",
                        ),
                      h.thead
                        .class("border-b border-line text-xs text-ink-muted")
                        .children(
                          h.tr.children(
                            heading("When"),
                            heading("Action"),
                            heading("Machines", `text-start ${hiddenOnPhone}`),
                            heading("Result"),
                            heading("Duration", `text-end ${hiddenOnPhone}`),
                          ),
                        ),
                      h.tbody
                        .class("divide-y divide-line")
                        .children(
                          state.value.entries.map((entry, index) =>
                            entry._tag === "Batch"
                              ? batchRow(h, entry.batch, route)
                              : eventRow(h, entry, index),
                          ),
                        ),
                    ),
                ),
              state.value.hasMore &&
                limit < activityLimit &&
                h.div
                  .class("mt-4 flex justify-center")
                  .children(
                    Button(h, { onPress: Message.RequestedOlder() }).children("Show older"),
                  ),
            ),
          BatchDetailPanel(h, route),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveActivity.layer));
