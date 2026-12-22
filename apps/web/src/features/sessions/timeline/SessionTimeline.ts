import { Effect, Schema } from "effect";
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
import { isWithin, openedRows, rowKey, RowPlace, type TimelineRow } from "./timelineRows.ts";
import { promptLength, rowButton, RowKeyName, timelineTable } from "./TimelineTable.ts";
import { splitTime } from "./timeSplit.ts";

import type { PromptSteps } from "@fleetfrog/protocol/domain/history";

const TimelineRoute = AppRoute.subset(["Session"]);
type TimelineRoute = typeof TimelineRoute.Type;

const Message = UiSchema.TaggedEnum({
  Selected: { place: RowPlace },
  ChangedSelection: {},
  Pressed: { key: Schema.String, name: RowKeyName },
  Settled: { key: Schema.String },
  Toggled: { key: Schema.String },
  RequestedMore: {},
  Closed: {},
  Retried: {},
});

const rowsPerPage = 200;

const settle = Command.make(
  "Timeline/settle",
  { args: { key: Schema.String }, mode: "switch" },
  ({ key }) => Effect.sleep("120 millis").pipe(Effect.as(Message.Settled({ key }))),
);

const table = timelineTable<typeof Message.Type>({
  onSelect: (place) => Message.Selected({ place }),
  onPress: (key, name) => Message.Pressed({ key, name }),
  onToggle: (key) => Message.Toggled({ key }),
});

function selectionOf({ params, search }: TimelineRoute): RowPlace | null {
  return search.step === undefined
    ? null
    : { session: search.subagent ?? params.session, step: search.step };
}

function select(route: TimelineRoute, place: RowPlace | null, history: "push" | "replace") {
  const subagent = place?.session === route.params.session ? undefined : place?.session;

  return Router.patchSearch(AppRoute, route, { step: place?.step, subagent }, { history }).pipe(
    Command.asNoop,
  );
}

function shownSteps(
  steps: PromptSteps | null,
  { opened, limit }: { readonly opened: ReadonlyArray<string>; readonly limit: number },
  route: TimelineRoute,
) {
  if (steps === null) {
    return { rows: [], shown: [], open: new Set<string>(), selected: undefined };
  }

  const selection = selectionOf(route);
  const { rows, open } = openedRows(steps, opened, selection);
  const chosen = selection ? rows.findIndex(({ key }) => key === rowKey(selection)) : -1;

  return {
    rows,
    shown: rows.slice(0, Math.max(limit, chosen + 1)),
    open,
    selected: rows[chosen],
  };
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

      const { rows, shown, open, selected } = shownSteps(
        loadedValue($.queries.steps),
        $.model,
        route,
      );

      const move = (target: TimelineRow | null | undefined) => {
        if (!target) {
          return $.model;
        }

        const { key } = target;
        const next = $.evolve({ opened: [...open], focused: key }).run(focusRow(key));

        return selected === undefined ? next : next.run(settle.make({ key }));
      };

      const toggle = (row: TimelineRow) => {
        const { key, place } = row;

        if (!open.has(key)) {
          return $.evolve({ opened: [...open, key] });
        }

        const { focused } = $.model;
        const holdsFocus = rows.some((other) => other.key === focused && isWithin(other, key));

        const next = $.evolve({
          opened: [...open].filter((other) => other !== key),
          focused: holdsFocus ? key : focused,
        });

        return selected !== undefined && isWithin(selected, key)
          ? next.run(select(route, place, "replace"))
          : next;
      };

      const close = (key: string | undefined) =>
        selected === undefined || key === undefined
          ? $.model
          : $.evolve({ opened: [...open], focused: key })
              .run(select(route, null, "push"))
              .run(focusRow(key));

      return Message.match(message, {
        Selected: ({ place }) => {
          const key = rowKey(place);
          const next = $.evolve({ opened: [...open], focused: key });

          return key === selected?.key ? next : next.run(select(route, place, "push"));
        },
        ChangedSelection: () =>
          selected === undefined
            ? $.model
            : $.run(
                HtmlCommand.scrollIntoView(rowButton.at(selected.key), () => Component.noop, {
                  block: "nearest",
                }),
              ),
        Pressed: ({ key, name }) => {
          const index = shown.findIndex((row) => row.key === key);
          const row = shown[index];

          if (row === undefined) {
            return $.model;
          }

          const isSubagent = row.item.kind === "subagent";

          switch (name) {
            case "ArrowUp":
              return move(shown[index - 1]);
            case "ArrowDown":
              return move(shown[index + 1]);
            case "Home":
              return move(shown[0]);
            case "End":
              return move(shown.at(-1));
            case "ArrowRight":
              return !isSubagent ? $.model : open.has(key) ? move(shown[index + 1]) : toggle(row);
            case "ArrowLeft":
              return isSubagent && open.has(key) ? toggle(row) : move(row.within);
            case "Escape":
              return close(key);

            default: {
              const _exhaustive: never = name;

              return _exhaustive;
            }
          }
        },
        Settled: ({ key }) => {
          const row = rows.find((candidate) => candidate.key === key);

          return row === undefined || selected === undefined || key !== $.model.focused
            ? $.model
            : $.run(select(route, row.place, "replace"));
        },
        Toggled: ({ key }) => {
          const row = rows.find((candidate) => candidate.key === key);

          return row === undefined ? $.model : toggle(row);
        },
        RequestedMore: () => {
          const next = $.evolve({ limit: shown.length + rowsPerPage });
          const first = rows[shown.length];

          return first === undefined
            ? next
            : next.evolve({ focused: first.key }).run(focusRow(first.key));
        },
        Closed: () => close(selected?.key),
        Retried: () => $.run(refreshReader.make({})),
      });
    },
    view: (h, { focused, ...model }) => {
      const { owner, purges, route, position } = h.props;
      const result = keepLoaded(h.queries.steps);
      const steps = AsyncResult.isSuccess(result) ? result.value : null;
      const { rows, shown, open, selected } = shownSteps(steps, model, route);
      const tabStop = shown.find(({ key }) => key === focused) ?? selected ?? shown[0];
      const length = steps && promptLength(steps.runs);
      const cost = steps && steps.runs[0].cost;
      const withSubagents = steps !== null && steps.runs.length > 1;

      return h.div
        .class(
          "@container space-y-4 " +
            (selected === undefined
              ? "[--covered:0rem]"
              : "[--covered:calc(var(--details)+1rem)] [--details:min(20rem,45dvh)] short:[--details:30dvh]"),
        )
        .children(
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
          steps !== null &&
            rows.length > 0 &&
            h.div
              .key("steps")
              .class("rounded-lg border border-line bg-surface")
              .children(
                table(h, {
                  steps,
                  rows: shown,
                  stateOf: (key) => ({
                    current: key === selected?.key,
                    tabStop: key === tabStop?.key,
                    open: open.has(key),
                  }),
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
