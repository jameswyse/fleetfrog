import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { DocumentHeading } from "../../../markdown/documentHeadings.ts";
import { Tick } from "../../../markdown/tasks.ts";
import { cutNotice } from "../cutNotice.ts";
import { measureHeight } from "../measureHeight.ts";
import { PreviewFile } from "../previewFile.ts";
import { previewEmpty, previewFailure, previewLoading } from "../previewNotice.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { MarkdownDocument, ShownTicks } from "./MarkdownDocument.ts";
import { ReadDocument } from "./ReadDocument.ts";

const Message = UiSchema.TaggedEnum({
  Read: { headings: Schema.Array(DocumentHeading) },
  Changed: { marked: Schema.Boolean },
  Failed: {},
  Retried: {},
  OpenedFile: { path: Schema.String },
  Ticked: { tick: Tick },
  Measured: { height: Schema.Finite },
});

export const MarkdownPreview = Html.component({
  name: "MarkdownPreview",
  props: Schema.Struct({
    file: PreviewFile,
    files: Schema.Array(PreviewFile),
    place: PreviewPlace,
    ticks: Schema.NullOr(ShownTicks),
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
  queries: {
    saved: {
      query: ReadDocument,
      args: ({ props: { file, files } }) => ({ file, files }),
      onChange: (saved) =>
        AsyncResult.isFailure(saved)
          ? Message.Failed()
          : AsyncResult.isSuccess(saved) && !saved.waiting
            ? Message.Read({ headings: saved.value.headings })
            : undefined,
    },
  },
})
  .make({
    init: () => null,
    update: {
      Read: ($, read) => $.emit(read),
      Changed: ($, changed) => $.emit(changed),
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      OpenedFile: ($, opened) => $.emit(opened),
      Ticked: ($, ticked) => $.emit(ticked),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h) => {
      const { file, place, ticks } = h.props;
      const { saved } = h.queries;
      const shown = loadedValue(saved);

      if (shown === null) {
        return AsyncResult.isFailure(saved)
          ? previewFailure(h, { retrying: saved.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      return h.div.class("min-h-full bg-surface").children(
        RefreshNotice(h, { subject: "this file", results: [saved], onRetry: Message.Retried() }),
        shown.text === ""
          ? previewEmpty(h)
          : h.div
              .attr("data-printed-document", "")
              .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
              .class(
                "mx-auto max-w-3xl space-y-4 px-5 py-6 max-xs:px-3 text-[0.9375rem] leading-relaxed sm:px-8",
              )
              .children(
                MarkdownDocument(h, {
                  props: { saved: shown, path: file.path, place, ticks, marksChanges: true },
                  onEmit: {
                    Changed: ({ marked }) => Message.Changed({ marked }),
                    OpenedFile: ({ path }) => Message.OpenedFile({ path }),
                    Ticked: ({ tick }) => Message.Ticked({ tick }),
                  },
                }),
                cutNotice(h, file.size, place),
              ),
      );
    },
  })
  .pipe(Component.provide(ReadDocument.layer));
