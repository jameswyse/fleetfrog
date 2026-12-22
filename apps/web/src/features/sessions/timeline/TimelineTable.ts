import { Html } from "effect/ui/html";
import { ChevronRight, CircleX } from "lucide";

import { formatDuration, formatShortDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";

import { axisTicks } from "./axisTicks.ts";
import {
  describeStart,
  durationOf,
  rowColors,
  rowName,
  rowSummary,
  shortCost,
} from "./timelineLabels.ts";

import type { RowPlace, TimelineRow } from "./timelineRows.ts";

export const rowButton = Html.ref("Timeline step", "button");

const columns =
  "grid grid-cols-[minmax(0,1fr)_auto_4.75rem] items-center gap-x-3 px-2 @timeline:grid-cols-[minmax(0,24rem)_minmax(0,1fr)_6.75rem_4.75rem] @timeline:px-3 ";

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

export function TimelineTable<M>(
  h: Html.H<M>,
  options: {
    readonly rows: ReadonlyArray<TimelineRow>;
    readonly length: number | null;
    readonly selected: string | null;
    readonly tabStop: string | null;
    readonly onSelect: (place: RowPlace) => M;
    readonly onMove: (key: string) => M;
    readonly onToggle: (key: string) => M;
    readonly onClose: M;
  },
) {
  const { rows, length, selected, tabStop, onSelect, onMove, onToggle, onClose } = options;
  const nests = rows.some(({ item }) => item.kind === "subagent");

  const pressed = (row: TimelineRow, index: number, key: string) => {
    const moveTo = (target: TimelineRow | undefined) => target && onMove(target.key);
    const open = row.item.kind === "subagent" ? row.item.open : null;

    switch (key) {
      case "ArrowUp":
        return moveTo(rows[index - 1]);
      case "ArrowDown":
        return moveTo(rows[index + 1]);
      case "Home":
        return moveTo(rows[0]);
      case "End":
        return moveTo(rows.at(-1));
      case "ArrowRight":
        return open === false ? onToggle(row.key) : open ? moveTo(rows[index + 1]) : undefined;
      case "ArrowLeft":
        return open ? onToggle(row.key) : moveTo(row.within ?? undefined);
      case "Escape":
        return selected === null ? undefined : onClose;
      default:
        return undefined;
    }
  };

  const heading = (text: string, className = "") =>
    h.th.key(text).attrs({ role: "columnheader", scope: "col" }).class(className).children(text);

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
              heading("Step", "text-start"),
              h.th
                .key("lane")
                .attrs({ role: "columnheader", scope: "col" })
                .children(
                  h.span.class("sr-only").children("Start"),
                  length !== null && timeAxis(h, length),
                ),
              heading("Time", "text-end"),
              heading("Cost", "text-end"),
            ),
        ),
      h.tbody
        .attr("role", "rowgroup")
        .class("block")
        .children(
          rows.map((row, index) => {
            const { key, level, item, place } = row;
            const current = key === selected;
            const duration = durationOf(row);
            const cost = shortCost(row);
            const summary = rowSummary(row);

            return h.tr
              .key(key)
              .attr("role", "row")
              .on("click", onSelect(place))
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
                    "flex min-w-0 items-center gap-1.5 text-start font-normal " +
                      (indents[level - 1] ?? deepest),
                  )
                  .children(
                    item.kind === "subagent"
                      ? h.button
                          .attrs({
                            type: "button",
                            tabindex: "-1",
                            "aria-expanded": item.open ? "true" : "false",
                            "aria-label": `Steps of subagent ${item.run.title ?? ""}`.trim(),
                          })
                          .on("click", onToggle(key))
                          .class(
                            "relative z-[1] -mx-1 grid size-8 shrink-0 place-items-center rounded text-ink-muted hover:bg-fill-hover hover:text-ink",
                          )
                          .children(
                            Icon(
                              h,
                              ChevronRight,
                              "size-4 " + (item.open ? "rotate-90" : "rtl:-scale-x-100"),
                            ),
                          )
                      : nests && h.span.class("w-6 shrink-0"),
                    h.span
                      .attr("aria-hidden", "true")
                      .class("size-2.5 shrink-0 rounded-xs " + rowColors[item.kind].swatch),
                    h.button
                      .ref(rowButton.at(key))
                      .attrs({
                        type: "button",
                        tabindex: key === tabStop ? "0" : "-1",
                        "aria-current": current ? "true" : undefined,
                      })
                      .on("click", onSelect(place))
                      .on(
                        "keydown",
                        ({ key: name, alt, ctrl, meta }) =>
                          alt || ctrl || meta ? undefined : pressed(row, index, name),
                        { preventDefault: true },
                      )
                      .class(
                        "flex min-h-8 min-w-0 flex-1 scroll-mt-48 items-center gap-1.5 text-start focus-visible:outline-0 after:pointer-events-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ink lg:scroll-mt-32 " +
                          (selected === null
                            ? "scroll-mb-4"
                            : "scroll-mb-[calc(min(20rem,45dvh)+2rem)]"),
                      )
                      .children(
                        level > 1 && h.span.class("sr-only").children(`Level ${level}: `),
                        h.span
                          .class("max-w-[60%] shrink-0 truncate font-medium")
                          .children(rowName(row)),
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
                h.td
                  .attrs({ role: "cell", title: describeStart(row) })
                  .class("@max-timeline:col-span-full @max-timeline:row-start-2")
                  .children(
                    h.span.class("sr-only").children(describeStart(row)),
                    h.svg
                      .attr("aria-hidden", "true")
                      .class("block h-5 w-full overflow-visible")
                      .children(
                        h.line
                          .attrs({ x1: "0", x2: "100%", y1: "10", y2: "10" })
                          .class("stroke-line stroke-1"),
                        bar(h, row, length),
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
                  .children(cost),
              );
          }),
        ),
    );
}
