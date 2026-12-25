import { Function, Schema } from "effect";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { formatShortDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";

import { toolFailureMark } from "../stepLabels.ts";
import { elapsedTicks } from "./axisTicks.ts";
import { BriefCost } from "./BriefCost.ts";
import { revealSelected } from "./revealSelected.ts";
import {
  costOf,
  describeStart,
  durationOf,
  rowColors,
  rowName,
  rowSummary,
} from "./timelineLabels.ts";
import { columns, lane, timeAxis } from "./timelineLanes.ts";
import { shortenWaits } from "./timeScale.ts";

import type { PromptSteps } from "@fleetfrog/protocol/domain/history";

import type { RowPlace, TimelineRow } from "./timelineRows.ts";

export const rowButton = Html.ref("Timeline step", "button");

export const RowKeyName = Schema.Literals([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Escape",
]);

const isRowKeyName = Schema.is(RowKeyName);

const indents = ["", "ps-3 @timeline:ps-5", "ps-6 @timeline:ps-10", "ps-9 @timeline:ps-15"];
const deepest = "ps-12 @timeline:ps-20";

export function promptLength([{ end }]: PromptSteps["runs"]) {
  return end === 0 ? null : end;
}

export const promptScale = Function.memoize(({ runs }: PromptSteps) => {
  const length = promptLength(runs);

  return length === null
    ? null
    : shortenWaits(
        runs.flatMap((run) => [run, ...run.steps]),
        length,
      );
});

interface RowState {
  readonly current: boolean;
  readonly tabStop: boolean;
  readonly open: boolean;
}

export function timelineTable<M>({
  onSelect,
  onPress,
  onToggle,
}: {
  readonly onSelect: (place: RowPlace) => M;
  readonly onPress: (key: string, name: typeof RowKeyName.Type) => M;
  readonly onToggle: (key: string) => M;
}) {
  const drawRow = (
    h: Html.H<M>,
    row: TimelineRow,
    steps: PromptSteps,
    { current, tabStop, open }: RowState,
  ) => {
    const { runs } = steps;
    const { key, level, item } = row;
    const duration = durationOf(row);
    const cost = costOf(row);
    const summary = rowSummary(row);

    const button = h.button
      .ref(rowButton.at(key))
      .attrs({
        type: "button",
        tabindex: tabStop ? "0" : "-1",
        "aria-current": current ? "true" : undefined,
        "aria-expanded": item.kind === "subagent" ? (open ? "true" : "false") : undefined,
      })
      .on("click", onSelect(row.place))
      .on(
        "keydown",
        ({ key: name, alt, ctrl, meta }) =>
          alt || ctrl || meta || !isRowKeyName(name) ? undefined : onPress(key, name),
        { preventDefault: true },
      )
      .class(
        "flex min-h-8 min-w-0 flex-1 scroll-mt-32 scroll-mb-[calc(var(--covered)+3rem)] items-center gap-1.5 text-start max-xs:flex-wrap max-xs:gap-y-0 focus-visible:outline-0 after:pointer-events-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ink @timeline:scroll-mb-[calc(var(--covered)+1rem)]",
      );

    return h.tr
      .key(key)
      .attr("role", "row")
      .on("click", onSelect(row.place))
      .class(
        columns +
          "relative min-h-9 cursor-pointer border-b border-line py-1 last:border-b-0 @timeline:py-0 " +
          (current
            ? "bg-accent-soft before:pointer-events-none before:absolute before:inset-0 before:border-2 before:border-accent"
            : "hover:bg-surface-raised"),
      )
      .children(
        h.th
          .attrs({ role: "rowheader", scope: "row" })
          .class(
            "flex min-w-0 items-center gap-1.5 text-start font-normal @max-timeline:col-span-full " +
              (indents[level - 1] ?? deepest),
          )
          .children(
            item.kind === "subagent"
              ? h.button
                  .attrs({
                    type: "button",
                    tabindex: "-1",
                    "aria-expanded": open ? "true" : "false",
                    "aria-label": `Steps of subagent ${item.run.title ?? ""}`.trim(),
                  })
                  .on("click", onToggle(key))
                  .class(
                    "relative z-[1] -mx-1 grid size-8 shrink-0 place-items-center rounded text-ink-muted hover:bg-fill-hover hover:text-ink",
                  )
                  .children(
                    Icon(h, ChevronRight, "size-4 " + (open ? "rotate-90" : "rtl:-scale-x-100")),
                  )
              : runs.length > 1 && h.span.class("w-6 shrink-0 max-xs:hidden"),
            h.span
              .attr("aria-hidden", "true")
              .class("size-2.5 shrink-0 rounded-xs " + rowColors[item.kind].swatch),
            (current ? button.onMount(revealSelected()) : button).children(
              level > 1 && h.span.class("sr-only").children(`Level ${level}: `),
              h.span
                .class("max-w-[60%] shrink-0 truncate font-medium max-xs:max-w-full")
                .children(rowName(row)),
              " ",
              item.kind === "tool" && item.failure !== null && toolFailureMark(h, item.failure),
              " ",
              summary !== null &&
                h.span
                  .attr("dir", item.kind === "tool" ? "ltr" : "auto")
                  .class(
                    "min-w-0 truncate " +
                      (item.kind === "subagent" ? "" : "text-ink-muted ") +
                      (item.kind === "tool" ? "font-mono text-xs" : ""),
                  )
                  .children(summary),
            ),
          ),
        h.td
          .attrs({ role: "cell", title: describeStart(row) })
          .class("max-xs:col-span-full")
          .children(
            h.span.class("sr-only").children(describeStart(row)),
            lane(h, [row], { scale: promptScale(steps), color: rowColors[item.kind].bar }),
          ),
        h.td
          .attr("role", "cell")
          .class(
            "text-end whitespace-nowrap tabular-nums max-xs:text-start max-xs:whitespace-normal",
          )
          .children(
            item.kind === "compaction"
              ? null
              : duration === null
                ? h.span.class("text-ink-muted").children("Unknown")
                : formatShortDuration(duration),
          ),
        h.td
          .attr("role", "cell")
          .class("text-end whitespace-nowrap text-ink-muted tabular-nums")
          .children(cost === undefined ? null : BriefCost(h, cost)),
      );
  };

  const drawings = Function.memoize(
    (_: TimelineRow) => new Map<string, ReturnType<typeof drawRow>>(),
  );

  const heading = (h: Html.H<M>, text: string, className = "") =>
    h.th.key(text).attrs({ role: "columnheader", scope: "col" }).class(className).children(text);

  return (
    h: Html.H<M>,
    {
      steps,
      rows,
      stateOf,
    }: {
      readonly steps: PromptSteps;
      readonly rows: ReadonlyArray<TimelineRow>;
      readonly stateOf: (key: string) => RowState;
    },
  ) => {
    const scale = promptScale(steps);

    return h.table
      .attr("role", "table")
      .class("block text-[0.8125rem]")
      .children(
        h.caption
          .class("sr-only")
          .children(
            "Steps in the order they started. The up and down arrow keys move between steps, and the left and right arrow keys close and open a subagent.",
          ),
        h.thead
          .attr("role", "rowgroup")
          .class("block")
          .children(
            h.tr
              .attr("role", "row")
              .class(
                columns +
                  "min-h-9 border-b border-line text-xs text-ink-muted @max-timeline:sr-only [&_th]:font-medium",
              )
              .children(
                heading(h, "Step", "text-start"),
                h.th
                  .key("lane")
                  .attrs({ role: "columnheader", scope: "col" })
                  .children(
                    h.span.class("sr-only").children("Start"),
                    scale !== null && timeAxis(h, elapsedTicks(scale), scale),
                  ),
                heading(h, "Time", "text-end"),
                heading(h, "Cost", "text-end"),
              ),
          ),
        h.tbody
          .attr("role", "rowgroup")
          .class("block")
          .children(
            rows.map((row) => {
              const state = stateOf(row.key);
              const drawn = drawings(row);
              const name = `${state.current} ${state.tabStop} ${state.open}`;
              const view = drawn.get(name) ?? drawRow(h, row, steps, state);
              drawn.set(name, view);

              return view;
            }),
          ),
      );
  };
}
