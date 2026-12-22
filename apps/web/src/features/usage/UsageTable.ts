import { ArrowDown, ArrowUp } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { seriesFill, seriesSwatch } from "./UsageChart.ts";
import {
  compactNumber,
  groupingLabels,
  groupName,
  GroupPicture,
  share as sharePercent,
  tokenLabels,
  wholeNumber,
} from "./usageLabels.ts";
import { groupKey, sortGroups } from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { TokenColumn } from "@fleetfrog/protocol/domain/preferences";
import type { UsageReport } from "@fleetfrog/protocol/domain/usage";

import type { UsageNames } from "./usageLabels.ts";
import type { UsagePeriod, UsageSort } from "./usageView.ts";

const cell =
  "px-2 sm:px-3 py-2 text-end whitespace-nowrap tabular-nums last:pe-3 sm:last:pe-4 sm:ps-8 ";

function tokenCell<M>(h: Html.H<M>, column: string, amount: number | null) {
  return h.td
    .key(column)
    .class(cell + "text-ink-muted")
    .attr("title", amount === null ? undefined : wholeNumber.format(amount))
    .children(
      amount === null
        ? [
            h.span.attr("aria-hidden", "true").children("–"),
            h.span.class("sr-only").children("Not reported"),
          ]
        : compactNumber.format(amount),
    );
}

export function UsageTable<M>(
  h: Html.H<M>,
  options: {
    readonly period: UsagePeriod;
    readonly names: UsageNames;
    readonly colors: ReadonlyArray<string>;
    readonly columns: ReadonlyArray<TokenColumn>;
    readonly sort: UsageSort;
    readonly ascending: boolean;
    readonly onSort: (sort: UsageSort) => M;
    readonly onDrill: ((id: string | null) => M) | null;
  },
) {
  const { period, names, colors, columns, sort, ascending, onSort, onDrill } = options;
  const { by, groups, total } = period;
  const all = totalTokens(total);
  const { label } = groupingLabels[by];

  const heading = (column: UsageSort, text: string) =>
    h.th
      .key(column)
      .attrs({
        scope: "col",
        "aria-sort": sort === column ? (ascending ? "ascending" : "descending") : undefined,
      })
      .class(
        "px-2 py-1 text-end font-normal first:w-full first:ps-3 first:text-start last:pe-3 sm:px-3 sm:ps-8 sm:first:ps-4 sm:last:pe-4",
      )
      .children(
        h.button
          .attr("type", "button")
          .on("click", onSort(column))
          .class(
            "inline-flex min-h-8 items-center gap-1 rounded text-[0.8125rem] font-medium whitespace-nowrap hover:text-accent-text " +
              (sort === column ? "text-ink" : "text-ink-muted"),
          )
          .children(text, sort === column && Icon(h, ascending ? ArrowUp : ArrowDown, "size-3.25")),
      );

  const amounts = (row: UsageReport["total"], tone: string) => [
    h.td
      .key("tokens")
      .class(cell + tone)
      .attr("title", wholeNumber.format(totalTokens(row)))
      .children(compactNumber.format(totalTokens(row))),
  ];

  const rest = (row: UsageReport["total"]) => [
    ...columns.map((column) => tokenCell(h, column, row[column])),
    h.td
      .key("sessions")
      .class(cell + "text-ink-muted")
      .children(wholeNumber.format(row.sessions)),
  ];

  const ordered = sortGroups(groups, {
    sort,
    ascending,
    name: (id) => (by === "day" ? groupKey(id) : groupName(by, id, names)),
  });

  return h.div
    .attrs({ tabindex: "0", role: "region", "aria-label": `Usage by ${label.toLowerCase()}` })
    .class("overflow-x-auto rounded-xl border border-line bg-surface")
    .children(
      h.table.class("w-full text-sm").children(
        h.thead(
          h.tr.children(
            heading("name", label),
            heading("tokens", "Tokens"),
            h.th
              .key("share")
              .attr("scope", "col")
              .class("px-2 text-end text-[0.8125rem] font-medium text-ink-muted sm:px-3 sm:ps-8")
              .children("Share"),
            columns.map((column) => heading(column, tokenLabels[column])),
            heading("sessions", "Sessions"),
          ),
        ),
        h.tbody.children(
          ordered.map((group) => {
            const { id } = group;
            const name = groupName(by, id, names);
            const share = all === 0 ? 0 : totalTokens(group) / all;
            const color = colors.indexOf(groupKey(id));

            return h.tr
              .key(groupKey(id))
              .class(
                "relative border-t border-line " +
                  (onDrill === null ? "" : "group hover:bg-surface-raised"),
              )
              .children(
                h.th
                  .attr("scope", "row")
                  .class(
                    "max-w-64 py-1.5 ps-3 pe-2 text-start font-semibold sm:max-w-none sm:ps-4 sm:pe-3",
                  )
                  .children(
                    h.span.class("flex min-h-8 min-w-22 items-center gap-2 sm:gap-3").children(
                      by !== "day" &&
                        h.span
                          .attr("aria-hidden", "true")
                          .class(
                            "size-2.5 shrink-0 rounded-xs lg:hidden " +
                              seriesSwatch(color < 0 ? null : color),
                          ),
                      h.span
                        .class("grid w-7 shrink-0 place-items-center text-ink-muted max-sm:hidden")
                        .children(GroupPicture(h, { by, id, names })),
                      onDrill === null
                        ? h.span.class("min-w-0 wrap-anywhere").children(name)
                        : h.button
                            .attrs({ type: "button", "aria-label": `Show only ${name}` })
                            .on("click", onDrill(id))
                            .class(
                              "min-w-0 text-start wrap-anywhere group-hover:text-accent-text after:absolute after:inset-0 focus-visible:outline-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent",
                            )
                            .children(name),
                    ),
                  ),
                amounts(group, "font-semibold"),
                h.td
                  .key("share")
                  .class(cell + "text-ink-muted")
                  .children(
                    h.span.class("flex items-center justify-end gap-3").children(
                      h.svg
                        .attr("aria-hidden", "true")
                        .class("h-1.5 w-24 rounded-xs bg-chip max-lg:hidden")
                        .children(
                          h.rect
                            .attrs({ width: `${(share * 100).toFixed(2)}%`, height: "100%" })
                            .class(seriesFill(by === "day" ? 0 : color < 0 ? null : color)),
                        ),
                      h.span.class("min-w-12").children(sharePercent.format(share)),
                    ),
                  ),
                rest(group),
              );
          }),
        ),
        h.tfoot(
          h.tr
            .class("border-t border-line bg-surface-raised font-semibold")
            .children(
              h.th
                .attr("scope", "row")
                .class("py-2.5 ps-3 pe-2 text-start sm:ps-4 sm:pe-3")
                .children("Total"),
              amounts(total, ""),
              h.td.key("share").class(cell),
              rest(total),
            ),
        ),
      ),
    );
}
