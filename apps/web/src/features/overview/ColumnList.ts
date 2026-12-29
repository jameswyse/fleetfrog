import { RotateCcw } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { SortableRows } from "#/ui/SortableRows.ts";

import { inColumnOrder, rearrangedColumns } from "./columnOrder.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OverviewColumn } from "./OverviewTable.ts";

const titleId = "column-list";

export function ColumnList<M, Column extends string>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly columns: ReadonlyArray<
      Pick<OverviewColumn<Column>, "column" | "label"> & { readonly content?: View.Content<M> }
    >;
    readonly offers?: (column: Column) => boolean;
    readonly order: ReadonlyArray<Column>;
    readonly shows: (column: Column) => boolean;
    readonly onToggle: (column: Column, shown: boolean) => M;
    readonly onAll: (shown: boolean) => M;
    readonly onReset?: M;
    readonly onOrder: (order: ReadonlyArray<Column>) => M;
  },
) {
  const { title, columns, offers = () => true, order, shows, onToggle, onOrder } = options;

  const offered = columns.filter(({ column }) => offers(column));
  const count = offered.filter(({ column }) => shows(column)).length;
  const all = count === offered.length;

  return h.div.attrs({ role: "group", "aria-labelledby": titleId }).children(
    SortableRows(h, {
      className: "",
      listClass: "",
      rowClass: "border-line not-last:border-b",
      heading: (moving) => [
        h.div.class("flex min-h-10 flex-wrap items-center gap-2 text-sm text-section").children(
          h.span
            .attr("id", titleId)
            .class(moving === null ? "me-auto font-semibold" : "sr-only")
            .children(
              title,
              h.span
                .class("ms-2 text-xs font-normal text-ink-muted")
                .children(`${count} of ${offered.length}`),
            ),
          moving === null &&
            Button(h, {
              tone: "quiet",
              size: "compact",
              onPress: options.onAll(!all),
              className: "text-accent-text pointer-coarse:min-h-11",
            }).children(all ? "Hide all" : "Show all"),
          moving === null &&
            options.onReset !== undefined &&
            Button(h, {
              tone: "quiet",
              size: "compact",
              onPress: options.onReset,
              className: "pointer-coarse:min-h-11",
            })
              .attr("aria-label", "Reset columns")
              .attr("title", "Reset columns")
              .children(Icon(h, RotateCcw)),
          moving !== null && `Select the handle where ${moving} should go`,
        ),
      ],
      onOrder: (arranged) => onOrder(rearrangedColumns(columns, order, arranged)),
      rows: inColumnOrder(columns, order)
        .filter(({ column }) => offers(column))
        .map(({ column, label, content }) => ({
          id: column,
          name: label,
          content: [
            h.label
              .class(
                "flex min-h-9 min-w-0 grow cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-surface-raised pointer-coarse:min-h-11",
              )
              .children(
                h.span.class("me-auto min-w-0 wrap-anywhere").children(content ?? label),
                h.input
                  .attr("type", "checkbox")
                  .checked(shows(column))
                  .on("change", ({ checked }) => onToggle(column, checked))
                  .class("size-4 shrink-0 accent-accent"),
              ),
          ],
        })),
    }),
  );
}
