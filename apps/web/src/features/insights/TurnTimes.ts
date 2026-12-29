import { plural } from "#/ui/plural.ts";

import { groupName, GroupPicture, shortStart, type UsageNames } from "../usage/usageLabels.ts";
import { change, difference, duration, example, sampleSize } from "./measures.ts";

import type { TurnTime } from "@fleetfrog/protocol/domain/insights";

import type { ReportView } from "./measures.ts";

const groupings = ["project", "week"] as const;
type By = (typeof groupings)[number];
const initial = 5;
const barSize = (value: number, maximum: number) => `${(100 * value) / Math.max(1, maximum)}%`;

export function TurnTimes<M>(
  h: ReportView<M>,
  {
    names,
    period,
    time,
    previous,
    by,
    all,
    onGroup,
    onToggle,
  }: {
    period: string;
    names: UsageNames;
    time: readonly TurnTime[];
    previous: readonly TurnTime[];
    by: By;
    all: boolean;
    onGroup: (by: By) => M;
    onToggle: M;
  },
) {
  const total = time.find((t) => t.by === "total");

  const card = h.section.class(
    "grid gap-4 rounded-xl border border-line bg-surface p-4 tabular-nums md:grid-cols-[15rem_1fr] md:gap-6 md:p-5 xl:grid-cols-[18rem_1fr]",
  );

  const title = h.h2.class("font-semibold text-base").children("Time in turns");

  if (!total?.timed) {
    return card.children(
      title,
      h.p.class("text-ink-muted").children("No turns have complete timing for this period."),
    );
  }

  const prior = previous.find((t) => t.by === "total");

  const delta =
    prior && prior.timed >= sampleSize && total.timed >= sampleSize
      ? change("turns", total.duration, prior.duration, period, duration)
      : null;

  const rows = time
    .filter((t) => t.by === by && t.timed > 0)
    .toSorted((a, b) =>
      by === "week" ? (a.id ?? "").localeCompare(b.id ?? "") : b.duration - a.duration,
    );

  const max = rows.reduce((m, row) => Math.max(m, row.duration), 0);

  const key = (
    color: string,
    label: string,
    value: number,
    source: TurnTime["longest"],
    description: string,
  ) =>
    h.div
      .class("flex flex-wrap items-center gap-2")
      .children(
        h.span.class(`size-2.5 rounded-xs ${color}`),
        label,
        h.span
          .class("ms-auto font-medium @max-[36rem]/page:[&>a]:justify-end")
          .children(example(h, duration(value), source, description)),
      );

  function render(start: number, end: number) {
    return rows.slice(start, end).map(({ id, duration: elapsed, tools, longest }) => {
      const name = by === "project" ? groupName("project", id, names) : shortStart(id ?? "");
      const details = `${duration(tools)} in tools, ${duration(elapsed - tools)} other time`;

      return h.li
        .key(`${by}:${id}`)

        .class("col-span-full grid grid-cols-subgrid items-center")
        .children(
          h.span
            .class("flex min-w-0 items-center gap-2")
            .children(
              by === "project" && GroupPicture(h, { by, id, names, key: "picture" }),
              h.span.attr("title", name).class("truncate").children(name),
            ),
          h.svg
            .attr("aria-hidden", "true")
            .class("h-3 w-full max-sm:order-last max-sm:col-span-full sm:h-4")
            .children(
              h.rect
                .attrs({ width: barSize(tools, max), height: "100%", rx: "2" })
                .class("fill-chart-6"),
              h.rect
                .attrs({
                  x: barSize(tools, max),
                  width: barSize(elapsed - tools, max),
                  height: "100%",
                  rx: "2",
                })
                .class("fill-chart-1"),
            ),
          h.span
            .class("text-end @max-[36rem]/page:[&>a]:justify-end")
            .children(example(h, duration(elapsed), longest, `Open the longest turn for ${name}`)),
          h.span
            .class(
              "col-span-full text-xs text-ink-muted max-sm:order-last sm:col-start-2 sm:col-end-3 sm:-mt-1",
            )
            .children(details),
        );
    });
  }

  return card.children(
    h.div
      .class("flex flex-col gap-1.5 border-line max-md:border-b max-md:pb-4 md:border-e md:pe-6")
      .children(
        title,
        h.div
          .class("text-3xl font-semibold tracking-tight")
          .children(
            example(h, duration(total.duration), total.longest, "Open the longest turn", delta),
          ),
        h.div
          .class("text-ink-muted")
          .children(
            difference(h, delta) ??
              `Timed ${total.timed.toLocaleString()} of ${plural(total.count, "turn")}`,
          ),
        h.div
          .class("mt-2 space-y-2")
          .children(
            key(
              "bg-chart-6",
              "In tools",
              total.tools,
              total.longestTools,
              "Open the turn with the most time in tools",
            ),
            key(
              "bg-chart-1",
              "Other time",
              total.duration - total.tools,
              total.longestOther,
              "Open the turn with the most other time",
            ),
          ),
        delta &&
          total.count !== total.timed &&
          h.p
            .class("mt-1 text-xs text-ink-muted")
            .children(`Timed ${total.timed.toLocaleString()} of ${plural(total.count, "turn")}.`),
      ),
    h.div.class("min-w-0 space-y-2").children(
      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
        h.h3.class("font-medium").children(by === "project" ? "By project" : "Week starting"),
        h.div
          .attrs({ role: "group", "aria-label": "Group time by" })
          .class("flex flex-wrap gap-0.5")
          .children(
            groupings.map((choice) =>
              h.button
                .key(choice)
                .attrs({ type: "button", "aria-pressed": choice === by ? "true" : "false" })
                .on("click", onGroup(choice))
                .class(
                  "min-h-9 rounded-md border border-transparent px-3 font-medium hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text",
                )
                .children(choice === "project" ? "Project" : "Week"),
            ),
          ),
      ),
      h.ul
        .class(
          "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 sm:grid-cols-[minmax(7rem,24%)_1fr_auto] sm:gap-y-1",
        )
        .children(
          render(0, initial),
          rows.length > initial &&
            h.li
              .key("show")
              .class("col-span-full")
              .children(
                h.button
                  .attrs({ type: "button", "aria-expanded": all ? "true" : "false" })
                  .class("min-h-9 font-medium text-accent-text hover:underline")
                  .on("click", onToggle)
                  .children(all ? "Show fewer" : `Show all ${plural(rows.length, by)}`),
              ),
          all && render(initial, rows.length),
        ),
    ),
  );
}
