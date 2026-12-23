import { Function, Schema } from "effect";
import { Html } from "effect/ui/html";
import { ChevronRight, CircleX } from "lucide";

import { formatDuration, formatShortDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";

import { MinimumFigure } from "../../usage/AmountFigure.ts";
import { axisTicks } from "./axisTicks.ts";
import { revealSelected } from "./revealSelected.ts";
import {
  describeStart,
  durationOf,
  rowColors,
  rowName,
  rowSummary,
  shortCost,
} from "./timelineLabels.ts";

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

const columns =
  "grid grid-cols-[minmax(0,1fr)_6.5rem_3.75rem] items-center gap-x-2 px-2 @timeline:gap-x-3 @timeline:grid-cols-[minmax(0,24rem)_minmax(0,1fr)_6.75rem_4.75rem] @timeline:px-3 ";

const indents = ["", "ps-3 @timeline:ps-5", "ps-6 @timeline:ps-10", "ps-9 @timeline:ps-15"];
const deepest = "ps-12 @timeline:ps-20";
const narrowestBar = 0.0025;

const percentage = (part: number) => `${(part * 100).toFixed(3)}%`;

function timeAxis<M>(h: Html.H<M>, length: number) {
  return h.svg
    .attr("aria-hidden", "true")
    .class("h-4 w-full overflow-visible")
    .children(
      axisTicks(length).map((tick) =>
        h.svgText
          .key(String(tick))
          .attrs({
            x: percentage(tick / length),
            y: "12",
            "text-anchor": tick === 0 ? "start" : tick > length * 0.9 ? "end" : "middle",
          })
          .class("fill-ink-muted tabular-nums")
          .children(tick === 0 ? "0" : formatDuration(tick)),
      ),
    );
}

function bar<M>(h: Html.H<M>, { start, end, item }: TimelineRow, length: number | null) {
  if (start === null || length === null) {
    return null;
  }

  const width = Math.max(narrowestBar, ((end ?? start) - start) / length);

  return h.rect
    .attrs({
      x: percentage(Math.min(start / length, 1 - width)),
      y: "5",
      width: percentage(width),
      height: "10",
    })
    .class(`stroke-2 [stroke-linejoin:round] ${rowColors[item.kind].bar}`);
}

export function promptLength([{ end }]: PromptSteps["runs"]) {
  return end === 0 ? null : end;
}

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
    { runs }: PromptSteps,
    { current, tabStop, open }: RowState,
  ) => {
    const { key, level, item } = row;
    const duration = durationOf(row);
    const cost = shortCost(row);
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
        "flex min-h-8 min-w-0 flex-1 scroll-mt-46 scroll-mb-[calc(var(--covered)+3rem)] items-center gap-1.5 text-start focus-visible:outline-0 after:pointer-events-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ink @timeline:scroll-mb-[calc(var(--covered)+1rem)] lg:scroll-mt-32",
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
              : runs.length > 1 && h.span.class("w-6 shrink-0"),
            h.span
              .attr("aria-hidden", "true")
              .class("size-2.5 shrink-0 rounded-xs " + rowColors[item.kind].swatch),
            (current ? button.onMount(revealSelected()) : button).children(
              level > 1 && h.span.class("sr-only").children(`Level ${level}: `),
              h.span.class("max-w-[60%] shrink-0 truncate font-medium").children(rowName(row)),
              " ",
              item.kind === "tool" &&
                item.failure !== null &&
                h.span
                  .class(
                    "inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-danger",
                  )
                  .children(Icon(h, CircleX, "size-3.5"), "Failed"),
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
        h.td.attrs({ role: "cell", title: describeStart(row) }).children(
          h.span.class("sr-only").children(describeStart(row)),
          h.svg
            .attr("aria-hidden", "true")
            .class("block h-5 w-full overflow-visible")
            .children(
              h.line
                .attrs({ x1: "0", x2: "100%", y1: "10", y2: "10" })
                .class("stroke-line stroke-1"),
              bar(h, row, promptLength(runs)),
            ),
        ),
        h.td
          .attr("role", "cell")
          .class("text-end whitespace-nowrap tabular-nums")
          .children(
            duration === null
              ? h.span.class("text-ink-muted").children("Unknown")
              : formatShortDuration(duration),
          ),
        h.td
          .attr("role", "cell")
          .class("text-end whitespace-nowrap text-ink-muted tabular-nums")
          .children(cost?.minimum ? MinimumFigure(h, cost.figure) : cost?.figure),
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
    const length = promptLength(steps.runs);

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
                    length !== null && timeAxis(h, length),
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
