import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ShownFile } from "@fleetfrog/protocol/library/shownItem";

import { documentAnchor, DocumentHeading } from "../../../markdown/documentHeadings.ts";
import { drawMarkdown } from "../../../markdown/drawMarkdown.ts";
import { followLinks } from "../../../markdown/followLinks.ts";
import { readMarkdown } from "../../../markdown/readMarkdown.ts";
import { countingHighlighter } from "../../../sessions/highlighted.ts";
import { cutNotice } from "../cutNotice.ts";
import { measureHeight } from "../measureHeight.ts";
import { previewEmpty, previewFailure, previewLoading } from "../previewNotice.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { documentViews } from "./documentViews.ts";
import { ReadDocument } from "./ReadDocument.ts";

const Message = UiSchema.TaggedEnum({
  Read: { headings: Schema.Array(DocumentHeading) },
  Failed: {},
  Retried: {},
  OpenedFile: { path: Schema.String },
  Measured: { height: Schema.Finite },
});
type Message = typeof Message.Type;

export const MarkdownPreview = Html.component({
  name: "MarkdownPreview",
  props: Schema.Struct({
    folder: Schema.String,
    path: Schema.String,
    size: Schema.Int,
    files: Schema.Array(ShownFile),
    place: PreviewPlace,
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
  queries: {
    saved: {
      query: ReadDocument,
      args: ({ props: { folder, path, size, files } }) => ({ folder, path, size, files }),
      onChange: (saved) =>
        AsyncResult.isFailure(saved)
          ? Message.Failed()
          : AsyncResult.isSuccess(saved)
            ? Message.Read({ headings: saved.value.headings })
            : undefined,
    },
  },
})
  .make({
    init: () => null,
    update: {
      Read: ($, read) => $.emit(read),
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      OpenedFile: ($, opened) => $.emit(opened),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h) => {
      const { folder, path, size, files, place } = h.props;
      const { saved } = h.queries;

      if (AsyncResult.isFailure(saved)) {
        return previewFailure(h, { retrying: saved.waiting, retry: Message.Retried() });
      }

      if (!AsyncResult.isSuccess(saved)) {
        return previewLoading(h);
      }

      const { text, emoji } = saved.value;

      if (text === "") {
        return previewEmpty(h);
      }

      const highlighter = countingHighlighter("");

      const views = documentViews<Message>(highlighter, saved.value, {
        folder,
        files,
        path,
        linksHeadings: place === "dashboard",
        drawsDiagrams: place === "dashboard",
        openFile: (opened) => Message.OpenedFile({ path: opened }),
      });

      return h.div.class("min-h-full bg-surface").children(
        h.div
          .attr("data-printed-document", "")
          .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
          .class(
            "mx-auto max-w-3xl space-y-4 px-5 py-6 max-xs:px-3 text-[0.9375rem] leading-relaxed sm:px-8",
          )
          .children(
            drawMarkdown(h, readMarkdown(text, emoji), {
              highlighter,
              anchor: documentAnchor,
              views,
            })
              .attr("dir", "auto")
              .class("space-y-3 wrap-break-word")
              .onMount(followLinks({ changesAddress: place === "dashboard" })),
            cutNotice(h, size, place),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadDocument.layer));
