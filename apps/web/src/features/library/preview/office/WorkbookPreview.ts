import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { plural } from "#/ui/plural.ts";
import { makeTabs } from "#/ui/Tabs.ts";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { linkScroller } from "../../../markdown/followLinks.ts";
import { kinds } from "../../libraryTypes.ts";
import { PreviewFile } from "../previewFile.ts";
import { openInLibrary, previewFailure, previewLoading, previewNotice } from "../previewNotice.ts";
import { previewAdvice } from "../previewPlace.ts";
import { SavedTable, tableOf } from "../table/readTable.ts";
import { besideTable, SortableTable } from "../table/SortableTable.ts";
import { ReadOfficeFile } from "./ReadOfficeFile.ts";
import { unreadNotes } from "./unreadNotes.ts";

import type { OfficeFile } from "./officeFile.ts";
import type { SavedSheet } from "./savedWorkbook.ts";

const Message = UiSchema.TaggedEnum({
  Read: {},
  ChoseSheet: { sheet: Schema.Int },
  ChangedFirstRow: {},
  Retried: {},
});

const Events = UiSchema.TaggedEnum({ Retried: {} });

const SheetTabs = makeTabs(Schema.String);

const nameOf = ({ name }: SavedSheet, place: number) =>
  name.trim() === "" ? `Sheet ${place + 1}` : name;

const sheetNote = ({ rows, cut }: SavedSheet) => {
  if (!cut) {
    return null;
  }

  return rows.length === 0
    ? {
        shows: "There’s no room left in the preview for this sheet.",
        advice: "Download the file to read it.",
      }
    : {
        shows: `This sheet shows its first ${plural(rows.length, "row")}.`,
        advice: previewAdvice.dashboard.readRest,
      };
};

const tabInView = Mount.make(
  "Library/sheetTabInView",
  { args: { sheet: Schema.Int } },
  (strip: HTMLElement, _shown, changes) =>
    Stream.runForEach(Stream.drop(changes, 1), ({ sheet }) =>
      Effect.sync(() => {
        const tab = strip.querySelectorAll('[role="tab"]')[sheet];

        tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }),
    ).pipe(Effect.as(Component.noop)),
);

function shownIn(
  saved: AsyncResult.AsyncResult<OfficeFile, unknown>,
  sheet: number,
  firstRowIsData: boolean,
) {
  const read = AsyncResult.isSuccess(saved) ? saved.value : null;
  const sheets = read?._tag === "Workbook" ? read.sheets : [];
  const place = Math.max(Math.min(sheet, sheets.length - 1), 0);
  const shown = sheets[place];

  return {
    sheet: place,
    table:
      shown === undefined ? null : tableOf(shown.rows, { firstRowIsData, columns: shown.columns }),
  };
}

export const WorkbookPreview = Html.component({
  name: "WorkbookPreview",
  props: Schema.Struct({
    file: PreviewFile,
    firstRowIsData: Schema.Boolean,
    kind: LibraryKind,
    icon: Schema.optionalKey(Schema.String),
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({ sheet: Schema.Int, table: Schema.NullOr(SavedTable) }),
  message: Message,
  events: Events,
  queries: {
    saved: {
      query: ReadOfficeFile,
      args: ({ props: { file } }) => ({
        address: file.address,
        size: file.size,
        format: "xlsx" as const,
      }),
      onChange: (saved) =>
        AsyncResult.isSuccess(saved) && !saved.waiting ? Message.Read() : undefined,
    },
  },
})
  .make({
    init: () => ({ sheet: 0, table: null }),
    onPropsChange: ({ firstRowIsData }, previous) =>
      firstRowIsData === previous.firstRowIsData ? undefined : Message.ChangedFirstRow(),
    update: {
      Read: ($) => $.evolve(shownIn($.queries.saved, $.model.sheet, $.props.firstRowIsData)),
      ChoseSheet: ($, { sheet }) =>
        $.evolve(shownIn($.queries.saved, sheet, $.props.firstRowIsData)),
      ChangedFirstRow: ($) =>
        $.evolve(shownIn($.queries.saved, $.model.sheet, $.props.firstRowIsData)),
      Retried: ($, retried) => $.emit(retried),
    },
    view: (h, { sheet, table }) => {
      const { file, firstRowIsData, kind, icon, standaloneFrom } = h.props;
      const { saved } = h.queries;

      if (!AsyncResult.isSuccess(saved)) {
        return AsyncResult.isFailure(saved)
          ? previewFailure(h, { retrying: saved.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      const read = saved.value;
      const shown = read._tag === "Workbook" ? read.sheets[sheet] : undefined;

      if (read._tag !== "Workbook" || shown === undefined || table === null) {
        return previewNotice(
          h,
          kinds[kind].icon,
          file.path.split("/").at(-1) ?? file.path,
          unreadNotes[read._tag === "TooLarge" ? "TooLarge" : "Unreadable"],
          standaloneFrom ? openInLibrary(h, standaloneFrom) : null,
          icon,
        );
      }

      const note = sheetNote(shown);

      const pane = h.div
        .key(`sheet-${sheet}`)
        .attr(linkScroller, "")
        .class("min-h-0 flex-1 overflow-auto overscroll-contain")
        .children(
          h.div.class("w-max min-w-full").children(
            note !== null &&
              h.p
                .key("cut")
                .class(`${besideTable}py-2.5 text-ink-muted`)
                .children(
                  `${note.shows} `,
                  standaloneFrom ? openInLibrary(h, standaloneFrom) : note.advice,
                ),
            table.headings.length === 0
              ? note === null &&
                  h.p
                    .key("empty")
                    .class(`${besideTable}py-6 text-ink-muted`)
                    .children("This sheet is empty.")
              : SortableTable(h, {
                  key: `rows-${sheet}-${firstRowIsData}`,
                  props: { table },
                }),
          ),
        );

      return h.div.class("flex size-full flex-col bg-surface").children(
        read.sheets.length === 1
          ? pane
          : SheetTabs(h, {
              key: "sheets",
              label: "Sheets",
              tabs: read.sheets.map((other, place) => ({
                value: String(place),
                label: nameOf(other, place),
              })),
              current: String(sheet),
              onChoose: (chosen) => Message.ChoseSheet({ sheet: Number(chosen) }),
              fill: true,
              header: (list) =>
                h.div
                  .onMount(tabInView({ sheet }))
                  .class(
                    "flex shrink-0 items-center gap-4 overflow-x-auto overflow-y-hidden overscroll-x-contain border-b border-line px-4 sm:px-5",
                  )
                  .children(
                    list,
                    read.unlisted > 0 &&
                      h.p
                        .class("shrink-0 text-[0.8125rem] whitespace-nowrap text-ink-muted")
                        .children(`${plural(read.unlisted, "more sheet")} in the file`),
                  ),
              content: pane,
            }),
      );
    },
  })
  .pipe(Component.provide(ReadOfficeFile.layer));
