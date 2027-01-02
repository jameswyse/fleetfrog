import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { withPrevious } from "#/rpc/keepLoaded.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { cutNotice } from "../cutNotice.ts";
import { measureHeight } from "../measureHeight.ts";
import { PreviewFile } from "../previewFile.ts";
import { previewEmpty, previewFailure, previewLoading } from "../previewNotice.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { ReadText, shownTextBytes } from "../ReadText.ts";
import { readTable, SavedTable } from "./readTable.ts";
import { besideTable, SortableTable } from "./SortableTable.ts";

const Message = UiSchema.TaggedEnum({
  Read: { text: Schema.String },
  ChangedFirstRow: {},
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Events = UiSchema.TaggedEnum({
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Shown = Schema.Struct({ text: Schema.String, table: SavedTable });

const shownFrom = (
  text: string,
  { file, firstRowIsData }: { readonly file: PreviewFile; readonly firstRowIsData: boolean },
) => ({
  text,
  table: readTable(text, {
    separator: file.mediaType === "text/tab-separated-values" ? "\t" : ",",
    cut: file.size > shownTextBytes,
    firstRowIsData,
  }),
});

export const TablePreview = Html.component({
  name: "TablePreview",
  props: Schema.Struct({
    file: PreviewFile,
    firstRowIsData: Schema.Boolean,
    place: PreviewPlace,
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({ shown: Schema.NullOr(Shown) }),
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
    init: () => ({ shown: null }),
    onPropsChange: ({ firstRowIsData }, previous) =>
      firstRowIsData === previous.firstRowIsData ? undefined : Message.ChangedFirstRow(),
    update: {
      Read: ($, { text }) => $.evolve({ shown: shownFrom(text, $.props) }),
      ChangedFirstRow: ($) =>
        $.model.shown === null
          ? $.model
          : $.evolve({ shown: shownFrom($.model.shown.text, $.props) }),
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h, { shown }) => {
      const { file, place, standaloneFrom } = h.props;
      const text = withPrevious(h.queries.text, shown?.text ?? null);

      if (shown === null) {
        return AsyncResult.isFailure(text)
          ? previewFailure(h, { retrying: text.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      return h.div.class("min-h-full bg-surface").children(
        RefreshNotice(h, { subject: "this file", results: [text], onRetry: Message.Retried() }),
        h.div
          .key("table")
          .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
          .class("w-max min-w-full bg-surface")
          .children(
            cutNotice(h, file.size, place, standaloneFrom, besideTable + "py-2.5"),
            shown.table.headings.length === 0
              ? previewEmpty(h)
              : SortableTable(h, { key: "rows", props: { table: shown.table } }),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
