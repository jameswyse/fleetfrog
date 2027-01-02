import { Effect, Schema, Stream } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowUp } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { linkScroller } from "../../../markdown/followLinks.ts";
import { SavedTable, sortRows, TableSort } from "./readTable.ts";

const Message = UiSchema.TaggedEnum({
  ChangedTable: {},
  Sorted: { column: Schema.Int },
  ShowedMore: {},
});

const cellsAtATime = 20_000;

const rowsAtATime = ({ headings }: SavedTable) =>
  Math.max(1, Math.min(500, Math.floor(cellsAtATime / Math.max(headings.length, 1))));

const nextSort = (sort: TableSort | null, column: number): TableSort | null => {
  if (sort?.column !== column) {
    return { column, ascending: true };
  }

  return sort.ascending ? { column, ascending: false } : null;
};

const startFromTop = Mount.make(
  "Library/tableStartFromTop",
  { args: { sort: Schema.NullOr(TableSort) } },
  (table: HTMLElement, _sorted, changes) =>
    Stream.runForEach(Stream.drop(changes, 1), () =>
      Effect.sync(() => {
        const scroller = table.closest(`[${linkScroller}]`);

        if (scroller !== null) {
          scroller.scrollTop = 0;
        }
      }),
    ).pipe(Effect.as(Component.noop)),
);

const cellClass = "border-b border-line px-3 first:ps-4 last:pe-4 sm:first:ps-5 sm:last:pe-5 ";

export const besideTable =
  "sticky start-0 w-fit max-w-[calc(100vw-2.5rem)] px-4 text-[0.8125rem] sm:px-5 ";

const longCell = 300;

const shownCell = <M>(h: Html.H<M>, cell: string) =>
  cell.length > longCell ? h.div.attr("title", cell).class("line-clamp-6").children(cell) : cell;

export const SortableTable = Html.component({
  name: "SortableTable",
  props: Schema.Struct({ table: SavedTable }),
  model: Schema.Struct({
    rows: SavedTable.fields.rows,
    sort: Schema.NullOr(TableSort),
    batches: Schema.Int,
  }),
  message: Message,
}).make({
  init: ({ props: { table } }) => ({ rows: table.rows, sort: null, batches: 1 }),
  onPropsChange: ({ table }, previous) =>
    table === previous.table ? undefined : Message.ChangedTable(),
  update: {
    ChangedTable: ($) => {
      const { table } = $.props;
      const kept = $.model.sort;
      const sort = kept !== null && kept.column < table.headings.length ? kept : null;

      return $.evolve({ rows: sortRows(table, sort), sort, batches: 1 });
    },
    Sorted: ($, { column }) => {
      const sort = nextSort($.model.sort, column);

      return $.evolve({ rows: sortRows($.props.table, sort), sort, batches: 1 });
    },
    ShowedMore: ($) => $.evolve({ batches: $.model.batches + 1 }),
  },
  view: (h, { rows, sort, batches }) => {
    const { table } = h.props;
    const { headings, numeric } = table;
    const visible = rows.slice(0, batches * rowsAtATime(table));
    const alignment = (column: number) => (numeric[column] ? "text-end tabular-nums " : "");

    const sortedBy = (column: number) =>
      sort?.column === column ? (sort.ascending ? "ascending" : "descending") : undefined;

    return h.div.children(
      h.table
        .onMount(startFromTop({ sort }))
        .class("min-w-full border-separate border-spacing-0 bg-surface text-[0.8125rem]")
        .children(
          h.thead.children(
            h.tr.children(
              headings.map((heading, column) =>
                h.th
                  .key(String(column))
                  .attrs({ scope: "col", "aria-sort": sortedBy(column) })
                  .class(
                    "sticky top-0 bg-surface py-0 align-bottom font-normal " +
                      cellClass +
                      (numeric[column] ? "text-end" : "text-start"),
                  )
                  .children(
                    h.button
                      .attr("type", "button")
                      .on("click", Message.Sorted({ column }))
                      .class(
                        "inline-flex min-h-9 max-w-80 items-center gap-1 rounded-sm text-start font-medium wrap-break-word hover:text-accent-text pointer-coarse:min-h-11 " +
                          (sort?.column === column ? "text-ink" : "text-ink-muted"),
                      )
                      .children(
                        heading.trim() === ""
                          ? `Column ${column + 1}`
                          : h.span.attr("title", heading).class("line-clamp-3").children(heading),
                        sort?.column === column &&
                          Icon(h, sort.ascending ? ArrowUp : ArrowDown, "size-3.25"),
                      ),
                  ),
              ),
            ),
          ),
          h.tbody.children(
            visible.map((row, index) =>
              h.tr.key(String(index)).children(
                headings.map((_, column) =>
                  h.td
                    .key(String(column))
                    .class(
                      "max-w-80 py-1.5 align-top wrap-break-word whitespace-pre-wrap " +
                        cellClass +
                        alignment(column),
                    )
                    .children(shownCell(h, row[column] ?? "")),
                ),
              ),
            ),
          ),
        ),
      h.div
        .key("end")
        .class(besideTable + "space-y-2 py-4 empty:hidden")
        .children(
          visible.length < rows.length &&
            h.div
              .key("more")
              .class("flex flex-wrap items-center gap-3")
              .children(
                h.p
                  .class("text-ink-muted")
                  .children(`${visible.length.toLocaleString()} of ${plural(rows.length, "row")}`),
                Button(h, { size: "compact", onPress: Message.ShowedMore() }).children(
                  "Show more rows",
                ),
              ),
          table.columns > headings.length &&
            h.p
              .key("columns")
              .class("text-ink-muted")
              .children(
                `This table shows the first ${headings.length} of ${plural(table.columns, "column")}.`,
              ),
        ),
    );
  },
});
