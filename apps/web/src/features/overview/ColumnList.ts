import { SortableRows } from "#/ui/SortableRows.ts";

import { inColumnOrder, rearrangedColumns } from "./columnOrder.ts";

import type { Html } from "effect/ui/html";

import type { OverviewColumn } from "./OverviewTable.ts";

const titleId = "column-list";

export function ColumnList<M, Column extends string>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly columns: ReadonlyArray<Pick<OverviewColumn<Column>, "column" | "label">>;
    readonly offers?: (column: Column) => boolean;
    readonly order: ReadonlyArray<Column>;
    readonly shows: (column: Column) => boolean;
    readonly onToggle: (column: Column, shown: boolean) => M;
    readonly onOrder: (order: ReadonlyArray<Column>) => M;
  },
) {
  const { title, columns, offers = () => true, order, shows, onToggle, onOrder } = options;

  return h.div.attrs({ role: "group", "aria-labelledby": titleId }).children(
    SortableRows(h, {
      className: "",
      listClass: "",
      rowClass: "",
      heading: (moving) => [
        h.div.class("px-3 pt-2 pb-1 text-xs text-ink-muted max-xs:px-0").children(
          h.span
            .attr("id", titleId)
            .class(moving === null ? "" : "sr-only")
            .children(title),
          moving !== null && `Select the handle where ${moving} should go`,
        ),
      ],
      onOrder: (arranged) => onOrder(rearrangedColumns(columns, order, arranged)),
      rows: inColumnOrder(columns, order)
        .filter(({ column }) => offers(column))
        .map(({ column, label }) => ({
          id: column,
          name: label,
          content: [
            h.label
              .class(
                "flex min-h-9 min-w-0 grow cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-surface-raised pointer-coarse:min-h-11",
              )
              .children(
                h.input
                  .attr("type", "checkbox")
                  .checked(shows(column))
                  .on("change", ({ checked }) => onToggle(column, checked))
                  .class("size-4 shrink-0 accent-accent"),
                label,
              ),
          ],
        })),
    }),
  );
}
