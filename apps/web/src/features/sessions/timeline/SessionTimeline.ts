import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { formatShortDuration } from "#/ui/formatDuration.ts";
import { Count } from "@fleetfrog/protocol/domain/count";

import { describeCost } from "../../usage/usageLabels.ts";
import { timeOf } from "../conversation.ts";
import { describeFailure, failureOf } from "../sessionFailure.ts";
import { noText } from "../sessionList.ts";
import { ReadPromptSteps, refreshReader } from "../sessionQueries.ts";
import { StepDetails } from "./StepDetails.ts";
import { splitParts } from "./timelineLabels.ts";
import { isWithin, rowKey, RowPlace, timelineRows, type TimelineRow } from "./timelineRows.ts";
import { rowButton, TimelineTable } from "./TimelineTable.ts";
import { splitTime } from "./timeSplit.ts";

import type { PromptSteps } from "@fleetfrog/protocol/domain/history";

const TimelineRoute = AppRoute.subset(["Session"]);
type TimelineRoute = typeof TimelineRoute.Type;

const Message = UiSchema.TaggedEnum({
  Selected: { place: RowPlace },
  ChangedSelection: {},
  Moved: { key: Schema.String },
  Toggled: { key: Schema.String },
  RequestedMore: {},
  Closed: {},
  Retried: {},
});

const rowsPerPage = 200;

function selectionOf({ params, search }: TimelineRoute): RowPlace | null {
  return search.step === undefined
    ? null
    : { session: search.subagent ?? params.session, step: search.step };
}

function select(route: TimelineRoute, place: RowPlace | null) {
  const subagent = place?.session === route.params.session ? undefined : place?.session;

  return Router.patchSearch(
    AppRoute,
    route,
    { step: place?.step, subagent },
    { history: "replace" },
  ).pipe(Command.asNoop);
}

function shownCount(rows: ReadonlyArray<TimelineRow>, limit: number, selected: RowPlace | null) {
  const chosen = selected === null ? -1 : rows.findIndex(({ key }) => key === rowKey(selected));

  return Math.max(limit, chosen + 1);
}

function openRows(rows: ReadonlyArray<TimelineRow>) {
  return rows.flatMap(({ key, item }) => (item.kind === "subagent" && item.open ? [key] : []));
}

function focusRow(key: string) {
  return HtmlCommand.focus(rowButton.at(key), () => Component.noop);
}

function splitBar<M>(h: Html.H<M>, steps: PromptSteps, length: number) {
  const { parts, overlaps } = splitTime(steps, length);
  const shown = splitParts.filter(({ part }) => parts[part] > 0);
  let from = 0;

  return h.div
    .key("split")
    .class("space-y-2")
    .children(
      h.svg
        .attr("aria-hidden", "true")
        .class("block h-2 w-full overflow-hidden rounded-xs")
        .children(
          shown.map(({ part, bar }) => {
            const x = from;
            from += parts[part];

            return h.rect
              .key(part)
              .attrs({
                x: `${((x / length) * 100).toFixed(3)}%`,
                y: "0",
                width: `${((parts[part] / length) * 100).toFixed(3)}%`,
                height: "8",
              })
              .class(bar + " stroke-canvas stroke-2");
          }),
        ),
      h.ul
        .attr("aria-label", "Where the time went")
        .class("flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem]")
        .children(
          shown.map(({ part, label, swatch }) =>
            h.li
              .key(part)
              .class("flex items-center gap-2")
              .children(
                h.span.attr("aria-hidden", "true").class("size-2.5 shrink-0 rounded-xs " + swatch),
                h.span.class("text-ink-muted").children(label),
                h.span.class("font-medium tabular-nums").children(formatShortDuration(parts[part])),
              ),
          ),
        ),
      h.p
        .class("max-w-prose text-xs text-pretty text-ink-muted")
        .children(
          "A reply’s time runs from the end of the step before it, because agents don’t record when a reply starts. A tool’s time includes any wait for your approval.",
          overlaps &&
            " Time when several steps ran at once counts once: as a reply, then a subagent, then a tool.",
        ),
    );
}

export const SessionTimeline = Html.component({
  name: "SessionTimeline",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    route: TimelineRoute,
    at: Count,
    position: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    opened: Schema.Array(Schema.String),
    limit: Count,
    focused: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    steps: {
      query: ReadPromptSteps,
      args: ({ props: { owner, purges, route, at } }) => ({
        owner,
        purges,
        session: route.params.session,
        at,
      }),
    },
  },
})
  .make({
    init: () => ({ opened: [], limit: rowsPerPage, focused: null }),
    onPropsChange: ({ route }, previous) =>
      route.search.step === undefined ||
      (route.search.step === previous.route.search.step &&
        route.search.subagent === previous.route.search.subagent)
        ? undefined
        : Message.ChangedSelection(),
    update: ($, message) => {
      const { route } = $.props;
      const { opened, limit } = $.model;
      const selected = selectionOf(route);
      const steps = loadedValue($.queries.steps);
      const rows = steps === null ? [] : timelineRows(steps, opened, selected);

      return Message.match(message, {
        Selected: ({ place }) =>
          $.evolve({ opened: openRows(rows), focused: rowKey(place) }).run(select(route, place)),
        ChangedSelection: () =>
          selected === null
            ? $.model
            : $.run(
                HtmlCommand.scrollIntoView(rowButton.at(rowKey(selected)), () => Component.noop, {
                  block: "nearest",
                }),
              ),
        Moved: ({ key }) => {
          const target = rows.find((row) => row.key === key);
          const next = $.evolve({ opened: openRows(rows), focused: key }).run(focusRow(key));

          return selected === null || target === undefined
            ? next
            : next.run(select(route, target.place));
        },
        Toggled: ({ key }) => {
          const row = rows.find((candidate) => candidate.key === key);
          const open = openRows(rows);

          if (row === undefined || !open.includes(key)) {
            return $.evolve({ opened: [...open, key] });
          }

          const holds = (inside: string | null) =>
            rows.some((candidate) => candidate.key === inside && isWithin(candidate, key));

          const next = $.evolve({
            opened: open.filter((other) => other !== key),
            focused: (focused) => (holds(focused) ? key : focused),
          });

          return selected !== null && holds(rowKey(selected))
            ? next.run(select(route, row.place))
            : next;
        },
        RequestedMore: () => {
          const shown = shownCount(rows, limit, selected);
          const first = rows[shown]?.key ?? null;
          const next = $.evolve({ limit: shown + rowsPerPage, focused: first });

          return first === null ? next : next.run(focusRow(first));
        },
        Closed: () => {
          const next = $.evolve({ opened: openRows(rows) }).run(select(route, null));

          return selected === null ? next : next.run(focusRow(rowKey(selected)));
        },
        Retried: () => $.run(refreshReader.make({})),
      });
    },
    view: (h, { opened, limit, focused }) => {
      const { owner, purges, route, position } = h.props;
      const result = keepLoaded(h.queries.steps);
      const steps = AsyncResult.isSuccess(result) ? result.value : null;
      const selection = selectionOf(route);
      const rows = steps === null ? [] : timelineRows(steps, opened, selection);

      const shown = rows.slice(0, shownCount(rows, limit, selection));
      const selected = shown.find(({ key }) => selection !== null && key === rowKey(selection));
      const tabStop = shown.find(({ key }) => key === focused) ?? selected ?? shown[0];
      const { end = null, cost = null } = steps?.runs[0] ?? {};
      const length = end === 0 ? null : end;
      const withSubagents = steps !== null && steps.runs.length > 1;

      return h.div.class("@container space-y-4").children(
        h.p
          .key("facts")
          .class("flex min-h-5 flex-wrap gap-x-3 text-[0.8125rem] text-ink-muted tabular-nums")
          .children(
            position !== null && h.span.key("position").children(position),
            steps !== null &&
              steps.startedAt !== null &&
              h.span.key("start").children(timeOf(h, steps.startedAt)),
            length !== null && h.span.key("time").children(formatShortDuration(length)),
            cost !== null && h.span.key("cost").children(describeCost(cost, { withSubagents })),
          ),
        AsyncResult.isFailure(result) &&
          h.div
            .key("failure")
            .class("space-y-3")
            .children(
              h.p
                .attr("role", "alert")
                .children(describeFailure(failureOf(result) ?? null, "load this timeline")),
              Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        AsyncResult.isInitial(result) &&
          h.p
            .key("loading")
            .class("flex items-center gap-2 text-ink-muted")
            .children(Spinner(h), "Loading timeline…"),
        isOutdated([h.queries.steps]) &&
          h.p
            .key("outdated")
            .class("text-ink-muted")
            .children("This timeline couldn’t be refreshed. It may be out of date."),
        steps !== null &&
          rows.length === 0 &&
          h.p.key("empty").class("text-ink-muted").children("Nothing ran here."),
        steps !== null && length !== null && rows.length > 0 && splitBar(h, steps, length),
        rows.length > 0 &&
          h.div
            .key("steps")
            .class("rounded-lg border border-line bg-surface")
            .children(
              TimelineTable(h, {
                rows: shown,
                length,
                selected: selected?.key ?? null,
                tabStop: tabStop?.key ?? null,
                onSelect: (place) => Message.Selected({ place }),
                onMove: (key) => Message.Moved({ key }),
                onToggle: (key) => Message.Toggled({ key }),
                onClose: Message.Closed(),
              }),
            ),
        shown.length < rows.length &&
          Button(h, { onPress: Message.RequestedMore() })
            .key("more")
            .children(`Show more, ${(rows.length - shown.length).toLocaleString()} steps left`),
        selected !== undefined &&
          StepDetails(h, {
            row: selected,
            opened: route.params.session,
            event: { owner, purges, text: noText },
            onClose: Message.Closed(),
          }),
      );
    },
  })
  .pipe(Component.provide(ReadPromptSteps.layer));
