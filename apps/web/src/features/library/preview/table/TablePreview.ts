import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowUp } from "lucide";

import { withPrevious } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { linkScroller } from "../../../markdown/followLinks.ts";
import { cutNotice } from "../cutNotice.ts";
import { measureHeight } from "../measureHeight.ts";
import { PreviewFile } from "../previewFile.ts";
import { previewEmpty, previewFailure, previewLoading } from "../previewNotice.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { ReadText, shownTextBytes } from "../ReadText.ts";
import { readTable, SavedTable, sortRows, TableSort } from "./readTable.ts";

const Message = UiSchema.TaggedEnum({
  Read: { text: Schema.String },
  ChangedFirstRow: {},
  Sorted: { column: Schema.Int },
  ShowedMore: {},
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Events = UiSchema.TaggedEnum({
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Shown = Schema.Struct({
  text: Schema.String,
  table: SavedTable,
  rows: SavedTable.fields.rows,
});

function shownFrom(
  text: string,
  { file, firstRowIsData }: { readonly file: PreviewFile; readonly firstRowIsData: boolean },
  kept: TableSort | null,
) {
  const table = readTable(text, {
    separator: file.mediaType === "text/tab-separated-values" ? "\t" : ",",
    cut: file.size > shownTextBytes,
    firstRowIsData,
  });

  const sort = kept !== null && kept.column < table.headings.length ? kept : null;

  return { shown: { text, table, rows: sortRows(table, sort) }, sort };
}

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

const besideTable =
  "sticky start-0 w-fit max-w-[calc(100vw-2.5rem)] px-4 text-[0.8125rem] sm:px-5 ";

const longCell = 300;

const shownCell = <M>(h: Html.H<M>, cell: string) =>
  cell.length > longCell ? h.div.attr("title", cell).class("line-clamp-6").children(cell) : cell;

export const TablePreview = Html.component({
  name: "TablePreview",
  props: Schema.Struct({
    file: PreviewFile,
    firstRowIsData: Schema.Boolean,
    place: PreviewPlace,
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    shown: Schema.NullOr(Shown),
    sort: Schema.NullOr(TableSort),
    batches: Schema.Int,
  }),
  message: Message,
  events: Events,
  queries: {
    text: {
      query: ReadText,
      args: ({ props: { file } }) => ({ address: file.address, size: file.size }),
      onChange: (text) =>
        AsyncResult.isFailure(text)
          ? Message.Failed()
          : AsyncResult.isSuccess(text) && !text.waiting
            ? Message.Read({ text: text.value })
            : undefined,
    },
  },
})
  .make({
    init: () => ({ shown: null, sort: null, batches: 1 }),
    onPropsChange: ({ firstRowIsData }, previous) =>
      firstRowIsData === previous.firstRowIsData ? undefined : Message.ChangedFirstRow(),
    update: {
      Read: ($, { text }) => $.evolve(shownFrom(text, $.props, $.model.sort)),
      ChangedFirstRow: ($) =>
        $.model.shown === null
          ? $.model
          : $.evolve({ ...shownFrom($.model.shown.text, $.props, $.model.sort), batches: 1 }),
      Sorted: ($, { column }) => {
        const { shown } = $.model;
        const sort = nextSort($.model.sort, column);

        return shown === null
          ? $.model
          : $.evolve({ shown: { ...shown, rows: sortRows(shown.table, sort) }, sort, batches: 1 });
      },
      ShowedMore: ($) => $.evolve({ batches: $.model.batches + 1 }),
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h, { shown, sort, batches }) => {
      const { file, place, standaloneFrom } = h.props;
      const text = withPrevious(h.queries.text, shown?.text ?? null);

      if (shown === null) {
        return AsyncResult.isFailure(text)
          ? previewFailure(h, { retrying: text.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      const { table, rows } = shown;
      const { headings, numeric } = table;
      const visible = rows.slice(0, batches * rowsAtATime(table));
      const alignment = (column: number) => (numeric[column] ? "text-end tabular-nums " : "");

      const sortedBy = (column: number) =>
        sort?.column === column ? (sort.ascending ? "ascending" : "descending") : undefined;

      return h.div.class("min-h-full bg-surface").children(
        RefreshNotice(h, { subject: "this file", results: [text], onRetry: Message.Retried() }),
        h.div
          .key("table")
          .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
          .class("w-max min-w-full bg-surface")
          .children(
            cutNotice(h, file.size, place, standaloneFrom, besideTable + "py-2.5"),
            headings.length === 0
              ? previewEmpty(h)
              : h.table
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
                                    : h.span
                                        .attr("title", heading)
                                        .class("line-clamp-3")
                                        .children(heading),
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
                        .children(
                          `${visible.length.toLocaleString()} of ${plural(rows.length, "row")}`,
                        ),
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
          ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
