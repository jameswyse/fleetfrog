import { ArrowDown, ArrowUp } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { seriesPaint } from "#/ui/seriesColors.ts";
import { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";

import { AmountFigure } from "./AmountFigure.ts";
import {
  amountText,
  columnLabels,
  compactNumber,
  describeUnpriced,
  groupingLabels,
  groupName,
  GroupPicture,
  measureLabels,
  money,
  shareText,
  shortMoney,
  wholeNumber,
} from "./usageLabels.ts";
import {
  isBreakdown,
  breakdownCosts,
  amountOf,
  dayColor,
  groupKey,
  sortGroups,
} from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { UsageColumn, UsageSort } from "@fleetfrog/protocol/domain/preferences";
import type { UsageTotal } from "@fleetfrog/protocol/domain/usage";

import type { UsageNames } from "./usageLabels.ts";
import type { SeriesColors, UsagePeriod } from "./usageView.ts";

const cell =
  "px-1.5 sm:px-3 py-2 text-end whitespace-nowrap tabular-nums last:pe-3 sm:last:pe-4 sm:ps-4 2xl:ps-8 ";

const wideOnly = "max-xl:hidden ";
const lastWhenNarrow = "max-xl:pe-3 sm:max-xl:pe-4 ";

function columnFigure<M>(h: Html.H<M>, column: UsageColumn, row: UsageTotal) {
  const { [column]: amount } = row;

  if (amount === null) {
    return {
      title: undefined,
      figure:
        column === "cacheSaving"
          ? "Unpriced"
          : [
              h.span.attr("aria-hidden", "true").children("–"),
              h.span.class("sr-only").children("Not reported"),
            ],
    };
  }

  return column === "cacheSaving"
    ? { title: money(amount), figure: shortMoney(amount) }
    : { title: wholeNumber.format(amount), figure: compactNumber.format(amount) };
}

function detailRow<M>(h: Html.H<M>, columns: ReadonlyArray<UsageColumn>, row: UsageTotal) {
  return (
    columns.length > 0 &&
    h.tr
      .key("details")
      .class("xl:hidden")
      .children(
        h.td
          .attr("colspan", "5")
          .class("px-3 pb-2.5 sm:px-4")
          .children(
            h.dl
              .class(
                "flex flex-wrap gap-x-4 gap-y-1 text-xs font-normal text-ink-muted tabular-nums",
              )
              .children(
                columns.map((column) => {
                  const { title, figure } = columnFigure(h, column, row);

                  return h.div
                    .key(column)
                    .class("flex flex-wrap gap-1.5")
                    .children(
                      h.dt.children(columnLabels[column]),
                      h.dd.attr("title", title).class("text-ink").children(figure),
                    );
                }),
              ),
          ),
      )
  );
}

export function UsageTable<M>(
  h: Html.H<M>,
  options: {
    readonly simple: boolean;
    readonly period: UsagePeriod;
    readonly measure: UsageMeasure;
    readonly names: UsageNames;
    readonly colors: SeriesColors;
    readonly columns: ReadonlyArray<UsageColumn>;
    readonly sort: UsageSort;
    readonly ascending: boolean;
    readonly onSort: (sort: UsageSort) => M;
    readonly rows: number;
    readonly onShowMore: M;
    readonly onDrill: ((id: string | null) => M) | null;
  },
) {
  const {
    period,
    measure,
    names,
    colors,
    columns,
    sort,
    ascending,
    rows,
    onSort,
    onShowMore,
    onDrill,
  } = options;

  const { by, groups, total } = period;
  const all = amountOf(measure, total).value;
  const { label } = groupingLabels[by];

  const sortButton = (column: UsageSort, text: string) =>
    h.button
      .key(column)
      .attr("type", "button")
      .on("click", onSort(column))
      .class(
        "inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center gap-1 rounded text-[0.8125rem] font-medium whitespace-nowrap @max-[22rem]/usage-table:whitespace-normal @max-[22rem]/usage-table:wrap-anywhere hover:text-accent-text " +
          (sort === column ? "text-ink" : "text-ink-muted"),
      )
      .children(text, sort === column && Icon(h, ascending ? ArrowUp : ArrowDown, "size-3.25"));

  const heading = (column: UsageSort, text: string, visibility = "") =>
    h.th
      .key(column)
      .attrs({
        scope: "col",
        "aria-sort": sort === column ? (ascending ? "ascending" : "descending") : undefined,
      })
      .class(
        visibility +
          "px-1.5 py-1 text-end font-normal first:w-full first:ps-3 first:text-start last:pe-3 sm:px-3 sm:ps-4 2xl:ps-8 sm:first:ps-4 sm:last:pe-4",
      )
      .children(sortButton(column, text));

  const hiddenOnPhone = (column: UsageMeasure) => (column === measure ? "" : "max-sm:hidden ");

  const sortCaption = () => {
    if (sort === "name" || (!options.simple && sort === "sessions") || sort === measure) {
      return null;
    }

    const amount = sort === "cost" || sort === "tokens";

    if (!amount && sort !== "sessions" && columns.includes(sort)) {
      return null;
    }

    const name =
      sort === "sessions" ? "Sessions" : amount ? measureLabels[sort] : columnLabels[sort];

    return h.caption
      .class("px-3 py-2 text-start text-xs text-ink-muted sm:px-4", amount && "sm:hidden")
      .children(`Sorted by ${name}, ${ascending ? "ascending" : "descending"}`);
  };

  const breakdown = isBreakdown(by);
  const costs = breakdownCosts(period);

  const amounts = (row: UsageTotal, tone: string, id?: string | null) =>
    UsageMeasure.literals.map((column) => {
      const cost = column === "cost" && id !== undefined ? costs?.get(id) : undefined;
      const amount = cost ?? amountOf(column, row);

      return h.td
        .key(column)
        .class(cell + hiddenOnPhone(column) + (column === measure ? tone : "text-ink-muted"))
        .attr(
          "title",
          amount.unpriced > 0
            ? `${amountText(column, amount)}. ${describeUnpriced(amount.unpriced)}`
            : amountText(column, amount),
        )
        .children(
          AmountFigure(h, {
            measure: column,
            amount,
            size: column === "cost" && breakdown ? "whole" : "compact",
          }),
        );
    });

  const rest = (row: UsageTotal) =>
    options.simple
      ? []
      : [
          h.td
            .key("sessions")
            .class(cell + lastWhenNarrow + "text-ink-muted")
            .children(wholeNumber.format(row.sessions)),
          ...columns.map((column) => {
            const { title, figure } = columnFigure(h, column, row);

            return h.td
              .key(column)
              .class(cell + wideOnly + "text-ink-muted")
              .attr("title", title)
              .children(figure);
          }),
        ];

  const ordered = sortGroups(groups, {
    sort,
    ascending,
    name: (id) => (by === "day" ? groupKey(id) : groupName(by, id, names)),
  });

  const table = h.div
    .attrs({ tabindex: "0", role: "region", "aria-label": `Usage by ${label.toLowerCase()}` })
    .class(
      "relative @container/usage-table overflow-x-auto rounded-xl border border-line bg-surface",
    )
    .children(
      h.table.class("usage-table w-full text-sm").children(
        sortCaption(),
        h.thead
          .key("head")
          .class("section-heading")
          .children(
            h.tr.key("amounts").children(
              heading("name", label),
              UsageMeasure.literals.map((column) =>
                heading(column, measureLabels[column], hiddenOnPhone(column)),
              ),
              !options.simple &&
                h.th
                  .key("share")
                  .attr("scope", "col")
                  .class(
                    "px-1.5 ps-3 text-end text-[0.8125rem] font-medium text-ink-muted sm:px-3 sm:ps-4 2xl:ps-8",
                  )
                  .children(
                    "Share",
                    h.span
                      .class("max-sm:sr-only")
                      .children(` of ${measureLabels[measure].toLowerCase()}`),
                  ),
              !options.simple && heading("sessions", "Sessions", lastWhenNarrow),
              columns.map((column) => heading(column, columnLabels[column], wideOnly)),
            ),
            columns.length > 0 &&
              h.tr
                .key("details")
                .class("xl:hidden")
                .children(
                  h.td
                    .attr("colspan", "5")
                    .class("px-3 pb-1 sm:px-4")
                    .children(
                      h.div
                        .class("flex flex-wrap gap-x-4")
                        .children(
                          columns.map((column) =>
                            sortButton(column, columnLabels[column]).attr(
                              "aria-label",
                              `Sort by ${columnLabels[column]}${sort === column ? `, currently ${ascending ? "ascending" : "descending"}` : ""}`,
                            ),
                          ),
                        ),
                    ),
                ),
          ),
        ordered.slice(0, rows).map((group) => {
          const { id, pullRequest } = group;
          const name = groupName(by, id, names);
          const amount = amountOf(measure, group);
          const share = all === 0 ? 0 : amount.value / all;

          const paint = seriesPaint(
            by === "day" ? dayColor(period) : (colors[groupKey(id)] ?? null),
          );

          const row = h.tbody
            .key("group-" + groupKey(id))
            .class(
              "relative border-t border-line " +
                (onDrill === null ? "" : "group cursor-pointer hover:bg-surface-raised"),
            );

          return (onDrill === null ? row : row.on("click", onDrill(id))).children(
            h.tr.key("amounts").children(
              h.th
                .attr("scope", "row")
                .class(
                  "max-w-64 py-1.5 ps-3 pe-2 text-start font-semibold sm:max-w-none sm:ps-4 sm:pe-3",
                )
                .children(
                  h.span
                    .class(
                      "flex min-h-8 min-w-24 max-md:min-w-0 sm:min-w-36 items-center gap-2 sm:gap-3",
                    )
                    .children(
                      by !== "day" &&
                        h.span
                          .attr("aria-hidden", "true")
                          .class("size-2.5 shrink-0 rounded-xs xl:hidden " + paint.swatch),
                      !breakdown &&
                        h.span
                          .class(
                            "grid w-7 shrink-0 place-items-center text-ink-muted max-sm:hidden",
                          )
                          .children(GroupPicture(h, { key: id ?? "none", by, id, names })),
                      h.span.class("flex min-w-0 flex-wrap items-center gap-x-3").children(
                        onDrill === null
                          ? h.span.class("min-w-0 wrap-anywhere").children(name)
                          : h.button
                              .attrs({ type: "button", "aria-label": `Show only ${name}` })
                              .class(
                                "min-w-0 max-md:min-h-11 max-md:min-w-11 text-start wrap-anywhere group-hover:text-accent-text after:pointer-events-none after:absolute after:inset-0 focus-visible:outline-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent",
                              )
                              .children(name),
                        pullRequest !== undefined &&
                          h.a
                            .attrs({
                              href: pullRequest.url,
                              target: "_blank",
                              rel: "noreferrer",
                            })
                            .on("click", () => undefined)
                            .class(
                              "inline-flex min-h-6 max-md:min-h-11 max-md:min-w-11 shrink-0 items-center font-normal text-accent-text hover:underline",
                            )
                            .children(
                              `#${pullRequest.number}`,
                              h.span.class("sr-only").children(" (opens in a new tab)"),
                            ),
                      ),
                    ),
                ),
              amounts(group, "font-semibold", id),
              !options.simple &&
                h.td
                  .key("share")
                  .class(cell + "ps-3 text-ink-muted")
                  .children(
                    h.span.class("flex items-center justify-end gap-3").children(
                      h.svg
                        .attr("aria-hidden", "true")
                        .class("h-1.5 w-24 rounded-xs bg-chip max-xl:hidden")
                        .children(
                          h.rect
                            .attrs({ width: `${(share * 100).toFixed(2)}%`, height: "100%" })
                            .class(paint.fill),
                        ),
                      h.span.class("min-w-10 sm:min-w-12").children(shareText(amount, all)),
                    ),
                  ),
              rest(group),
            ),
            detailRow(h, columns, group),
          );
        }),
        h.tfoot.class("border-t border-line bg-surface-raised").children(
          h.tr
            .key("amounts")
            .class("font-semibold")
            .children(
              h.th
                .attr("scope", "row")
                .class("py-2.5 ps-3 pe-2 text-start sm:ps-4 sm:pe-3")
                .children("Total"),
              amounts(total, ""),
              !options.simple && h.td.key("share").class(cell),
              rest(total),
            ),
          detailRow(h, columns, total),
        ),
      ),
    );

  return h.div
    .class("space-y-2")
    .children(
      table,
      ordered.length > rows &&
        Button(h, { className: "max-md:min-h-11", onPress: onShowMore }).children(
          `Show more, ${wholeNumber.format(ordered.length - rows)} left`,
        ),
    );
}
