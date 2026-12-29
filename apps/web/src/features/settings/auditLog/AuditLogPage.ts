import { DateTime, Effect, Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { formatDuration } from "#/ui/formatDuration.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { nextFrame } from "#/ui/nextFrame.ts";
import { isPlainClick } from "#/ui/plainClick.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { activityLimit, activityPageSize } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  ActivityFilter,
  BatchId,
  type ActionBatch,
  type ActivityEntry,
} from "@fleetfrog/protocol/domain/activity";

import { describeBatch } from "../../actions/actionCopy.ts";
import { showsResult } from "../../actions/shownResult.ts";
import { chosenFilters, isFiltered, noFilters } from "./auditLogFilter.ts";
import { AuditLogFilters } from "./AuditLogFilters.ts";
import { AuditLogTabs } from "./AuditLogTabs.ts";
import { BatchDetailPanel, showBatch } from "./BatchDetailPanel.ts";
import { describeActor, describeRequester, describeEvent, eventMachine } from "./eventCopy.ts";
import { LiveActivity } from "./liveActivity.ts";
import { RunCountChips } from "./RunCountChips.ts";

import type { Hub, LiveRuns } from "#/rpc/Hub.ts";
import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

const cellClass = "px-4 py-3 align-top @max-4xl:px-3";
const actionClass = `${cellClass} text-start wrap-anywhere`;
const hiddenWhenNarrow = "@max-4xl:hidden";
const timeClass = `${cellClass} text-ink-muted whitespace-nowrap`;

const Message = UiSchema.TaggedEnum({
  OpenedBatch: { id: BatchId },
  RequestedOlder: { than: Schema.Finite },
  ReceivedEntries: {},
  ChangedFilters: {},
  ClearedFilters: {},
});
type Message = typeof Message.Type;

const showOlderId = "audit-log-show-older";

export class FocusOlderEntry extends Command.Service<FocusOlderEntry>()("web/FocusOlderEntry", {
  args: { than: Schema.Finite },
}) {
  static readonly layer = this.toLayer(({ than }) =>
    Effect.map(nextFrame, () => {
      const active = document.activeElement;

      if (active === document.body || active?.id === showOlderId) {
        [...document.querySelectorAll<HTMLElement>("tr[data-recorded-at]")]
          .find((row) => Number(row.dataset.recordedAt) < than)
          ?.focus({ preventScroll: true });
      }
    }),
  );
}

const recordedAt = (entry: ActivityEntry) =>
  entry._tag === "Batch" ? entry.batch.requestedAt : entry.at;

function batchRow(
  h: Html.H<Message>,
  batch: ActionBatch,
  route: Extract<AppRoute, { _tag: "AuditLog" }>,
) {
  const open = route.search.batch === batch.id;

  return h.tr
    .key(batch.id)
    .attrs({
      tabindex: "-1",
      "data-recorded-at": String(DateTime.toEpochMillis(batch.requestedAt)),
      ...showsResult(batch.id),
    })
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
            .attr("href", AppRoute.AuditLog.href({ search: { ...route.search, batch: batch.id } }))
            .on(
              "click",
              (event) => (isPlainClick(event) ? Message.OpenedBatch({ id: batch.id }) : undefined),
              {
                preventDefault: true,
              },
            )
            .class("underline-offset-2 after:absolute after:inset-0 hover:underline")
            .children(describeBatch(batch)),
          batch.requestedBy !== null &&
            h.span
              .class("block text-sm font-normal text-ink-muted")
              .children(`by ${describeRequester(batch)}`),
          h.div.class("mt-1.5 font-normal @4xl:hidden").children(RunCountChips(h, batch.counts)),
        ),
      h.td
        .class(`${cellClass} text-ink-muted ${hiddenWhenNarrow}`)
        .children(batch.machineNames.join(", ")),
      h.td.class(`${cellClass} ${hiddenWhenNarrow}`).children(RunCountChips(h, batch.counts)),
      h.td
        .class(
          `${cellClass} text-end whitespace-nowrap text-ink-muted tabular-nums ${hiddenWhenNarrow}`,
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
  key: string,
  machines: readonly PicturedMachine[],
) {
  const actor = describeActor(entry);
  const name = eventMachine(entry.event);

  return h.tr
    .key(key)
    .attrs({
      tabindex: "-1",
      "data-recorded-at": String(DateTime.toEpochMillis(entry.at)),
    })
    .children(
      h.td.class(timeClass).children(RelativeTime(h, { key, props: { at: entry.at } })),
      h.th
        .attr("scope", "row")
        .class(`${actionClass} font-normal`)
        .children(
          describeEvent(entry),
          actor !== null && h.span.class("block text-sm text-ink-muted").children(`by ${actor}`),
        ),
      h.td.class(`${cellClass} text-ink-muted ${hiddenWhenNarrow}`).children(
        "machineId" in entry.event && name
          ? MachineLabel(h, {
              key,
              id: entry.event.machineId,
              machines,
              name,
            })
          : name,
      ),
      h.td.class(`${cellClass} ${hiddenWhenNarrow}`),
      h.td.class(`${cellClass} ${hiddenWhenNarrow}`),
    );
}

function entryRows(
  h: Html.H<Message>,
  entries: ReadonlyArray<ActivityEntry>,
  machines: readonly PicturedMachine[],
  route: Extract<AppRoute, { _tag: "AuditLog" }>,
) {
  const seen = new Map<string, number>();

  return entries.map((entry) => {
    if (entry._tag === "Batch") {
      return batchRow(h, entry.batch, route);
    }

    const event = `${entry.event._tag}:${entry.at.epochMilliseconds}`;
    const count = seen.get(event) ?? 0;
    seen.set(event, count + 1);

    return eventRow(h, entry, `${event}:${count}`, machines);
  });
}

const listedBy = ({ search }: Extract<AppRoute, { _tag: "AuditLog" }>) => [
  chosenFilters(search),
  search.before,
];

const linkClass = "text-sm text-accent-text underline-offset-2 hover:underline";

function olderHref(route: Extract<AppRoute, { _tag: "AuditLog" }>, oldest: ActivityEntry) {
  return AppRoute.AuditLog.href({ search: { ...route.search, before: recordedAt(oldest) } });
}

export const AuditLogPage = Html.component({
  name: "AuditLogPage",
  props: Schema.Struct({ route: AppRoute.subset(["AuditLog"]), admin: Schema.Boolean }),
  model: Schema.Struct({ limit: Schema.Int, olderThan: Schema.NullOr(Schema.Finite) }),
  message: Message,
  queries: {
    fleet: repositoryQuery,
    page: {
      query: LiveActivity,
      args: ({ props, model }) => {
        const { before } = props.route.search;
        const filter = chosenFilters(props.route.search);

        return Schema.is(ActivityFilter)(filter)
          ? { filter, limit: model.limit, ...(before && { before }) }
          : undefined;
      },
      onChange: (page) =>
        AsyncResult.isSuccess(page) && !page.waiting ? Message.ReceivedEntries() : undefined,
    },
  },
})
  .make({
    init: () => ({ limit: activityPageSize, olderThan: null }),
    onPropsChange: ({ route }, previous) =>
      Equal.equals(listedBy(route), listedBy(previous.route))
        ? undefined
        : Message.ChangedFilters(),
    update: {
      OpenedBatch: ($, { id }) => $.run(showBatch($.props.route, id)),
      RequestedOlder: ($, { than }) =>
        $.evolve({
          limit: (limit) => Math.min(limit + activityPageSize, activityLimit),
          olderThan: than,
        }),
      ReceivedEntries: ($) => {
        const { olderThan } = $.model;

        return olderThan === null
          ? $.model
          : $.evolve({ olderThan: null }).run(
              FocusOlderEntry.make({ than: olderThan }).pipe(Command.asNoop),
            );
      },
      ChangedFilters: ($) => $.evolve({ olderThan: null }),
      ClearedFilters: ($) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, noFilters).pipe(Command.asNoop)),
    },
    view: (h, { limit, olderThan }) => {
      const { route, admin } = h.props;
      const { before, ...newest } = route.search;
      const filtered = isFiltered(route.search) || before !== undefined;
      const { page } = h.queries;
      const loadingOlder = olderThan !== null;

      const state =
        AsyncResult.isSuccess(page) && (loadingOlder || !page.waiting) ? page.value : null;

      const oldest = state?._tag === "Ready" ? state.value.entries.at(-1) : undefined;

      const oversized = AsyncResult.isInitial(page) && !page.waiting;

      const clearFilters = Button(h, {
        className: "mt-4",
        onPress: Message.ClearedFilters(),
      }).children("Clear filters");

      const heading = (text: string, className = "text-start") =>
        h.th
          .attr("scope", "col")
          .class(`px-4 py-2.5 font-medium @max-4xl:px-3 ${className}`)
          .children(text);

      return SidebarPage<Message, Hub | Router.Router | Router.PatchSearch, LiveRuns>(h, {
        title: "Audit log",
        tabs: AuditLogTabs(h, { key: "views", props: { route } }),
        content: [
          AuditLogFilters(h, {
            key: "filters",
            props: { route, admin, fleet: currentFleet(h.queries.fleet) },
          }),
          before !== undefined &&
            h.p.class("text-sm text-ink-muted").children(
              `Entries up to ${dateAndTime.format(DateTime.toEpochMillis(before))}. `,
              h.a
                .attr("href", AppRoute.AuditLog.href({ search: newest }))
                .class(linkClass)
                .children("Show the newest entries"),
            ),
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
          state === null && !oversized && waitingForHub(h, h.queries.fleet, "settings", "Hub"),
          state?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-12 text-center text-sm text-danger")
              .children(state.message),
          state?._tag === "Ready" &&
            oldest === undefined &&
            h.div
              .class("rounded-xl border border-dashed border-line px-5 py-12 text-center text-sm")
              .children(
                h.p
                  .class("font-medium")
                  .children(filtered ? "Nothing matches these filters" : "Nothing recorded yet"),
                filtered && clearFilters,
              ),
          state?._tag === "Ready" &&
            oldest !== undefined &&
            h.div
              .attr("aria-busy", loadingOlder ? "true" : undefined)
              .class("@container")
              .children(
                h.div
                  .class("relative overflow-x-auto rounded-xl border border-line bg-surface")
                  .children(
                    h.table
                      .class("w-full text-sm @4xl:table-fixed")
                      .children(
                        h.caption
                          .class("sr-only")
                          .children(
                            "Audit log, newest first. Open a Git action to see each of its runs.",
                          ),
                        h.thead
                          .class("section-heading border-b border-line text-xs")
                          .children(
                            h.tr.children(
                              heading("When", "text-start @4xl:w-40"),
                              heading("Action"),
                              heading("Machines", `w-1/4 text-start ${hiddenWhenNarrow}`),
                              heading("Result", `w-36 text-start ${hiddenWhenNarrow}`),
                              heading("Duration", `w-28 text-end ${hiddenWhenNarrow}`),
                            ),
                          ),
                        h.tbody
                          .class("divide-y divide-line")
                          .children(
                            entryRows(
                              h,
                              state.value.entries,
                              currentFleet(h.queries.fleet)?.machines ?? [],
                              route,
                            ),
                          ),
                      ),
                  ),
                state.value.hasMore &&
                  h.div.class("mt-4 flex justify-center").children(
                    limit < activityLimit || loadingOlder
                      ? Button(h, {
                          disabled: loadingOlder,
                          focusableWhenDisabled: true,
                          onPress: Message.RequestedOlder({
                            than: DateTime.toEpochMillis(recordedAt(oldest)),
                          }),
                        })
                          .attr("id", showOlderId)
                          .children(loadingOlder && Spinner(h), "Show older")
                      : h.a
                          .attr("href", olderHref(route, oldest))
                          .class(linkClass)
                          .children("Show older entries"),
                  ),
              ),
          BatchDetailPanel(h, route, currentFleet(h.queries.fleet)?.machines ?? []),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveActivity.layer, FocusOlderEntry.layer]));
