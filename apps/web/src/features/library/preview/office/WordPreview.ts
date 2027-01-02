import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import {
  documentAnchor,
  DocumentHeading,
  documentHeadings,
} from "../../../markdown/documentHeadings.ts";
import { drawMarkdown } from "../../../markdown/drawMarkdown.ts";
import { followLinks } from "../../../markdown/followLinks.ts";
import { countingHighlighter } from "../../../sessions/highlighted.ts";
import { kinds } from "../../libraryTypes.ts";
import { documentViews, picture, readingPage } from "../markdown/documentViews.ts";
import { PreviewFile } from "../previewFile.ts";
import { openInLibrary, previewFailure, previewLoading, previewNotice } from "../previewNotice.ts";
import { previewAdvice } from "../previewPlace.ts";
import { ReadOfficeFile } from "./ReadOfficeFile.ts";
import { unreadNotes } from "./unreadNotes.ts";

import type { Markdown } from "effect/ui/html";

import type { OfficeFile } from "./officeFile.ts";

const Message = UiSchema.TaggedEnum({ Read: {}, Retried: {} });

const Events = UiSchema.TaggedEnum({
  Read: { headings: Schema.Array(DocumentHeading) },
  Retried: {},
});

const documentIn = (saved: AsyncResult.AsyncResult<OfficeFile, unknown>) =>
  AsyncResult.isSuccess(saved) && saved.value._tag === "Document" ? saved.value : null;

const isBlank = ({ cells }: Markdown.TableRow) =>
  cells.every(({ content }) => content.length === 0);

export const WordPreview = Html.component({
  name: "WordPreview",
  props: Schema.Struct({
    file: PreviewFile,
    kind: LibraryKind,
    icon: Schema.optionalKey(Schema.String),
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({ headings: Schema.Array(DocumentHeading) }),
  message: Message,
  events: Events,
  queries: {
    saved: {
      query: ReadOfficeFile,
      args: ({ props: { file } }) => ({
        address: file.address,
        size: file.size,
        format: "docx" as const,
      }),
      onChange: (saved) =>
        AsyncResult.isSuccess(saved) && !saved.waiting ? Message.Read() : undefined,
    },
  },
})
  .make({
    init: () => ({ headings: [] }),
    update: {
      Read: ($) => {
        const headings = documentHeadings({ blocks: documentIn($.queries.saved)?.blocks ?? [] });

        return $.evolve({ headings }).emit(Events.Read({ headings }));
      },
      Retried: ($, retried) => $.emit(retried),
    },
    view: (h, { headings }) => {
      const { file, kind, icon, standaloneFrom } = h.props;
      const { saved } = h.queries;

      if (!AsyncResult.isSuccess(saved)) {
        return AsyncResult.isFailure(saved)
          ? previewFailure(h, { retrying: saved.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      const read = saved.value;

      if (read._tag !== "Document" || read.blocks.length === 0) {
        return previewNotice(
          h,
          kinds[kind].icon,
          file.path.split("/").at(-1) ?? file.path,
          unreadNotes[
            read._tag === "TooLarge" || (read._tag === "Document" && read.cut)
              ? "TooLarge"
              : read._tag === "Document"
                ? "NothingShown"
                : "Unreadable"
          ],
          standaloneFrom ? openInLibrary(h, standaloneFrom) : null,
          icon,
        );
      }

      const highlighter = countingHighlighter("");

      const views = documentViews<typeof Message.Type>(
        highlighter,
        { headings, pictures: {}, files: [] },
        { path: file.path, linksHeadings: true, drawsDiagrams: false, openFile: null, tick: null },
      );

      return h.div.class("min-h-full bg-surface").children(
        h.div
          .attr("data-printed-document", "")
          .class(readingPage)
          .children(
            drawMarkdown(
              h,
              { document: { blocks: read.blocks }, footnotes: [] },
              {
                highlighter,
                anchor: documentAnchor,
                views: {
                  ...views,
                  Image: (html, { url, alt }) => {
                    const shown = read.pictures[url];

                    return shown === undefined
                      ? html.span
                          .class("text-ink-muted")
                          .children(alt === "" ? "Picture not shown" : `Picture not shown: ${alt}`)
                      : picture(html, {
                          source: shown.source,
                          alt,
                          size: { width: shown.width, height: shown.height, scalable: false },
                        });
                  },
                  Table: (html, table, headerRow, bodyRows) =>
                    html.div
                      .attrs({ tabindex: "0", role: "region", "aria-label": "Table" })
                      .class("overflow-x-auto overscroll-x-contain")
                      .children(
                        html.table
                          .class("text-sm")
                          .children(
                            !isBlank(table.headerRow) && html.thead.children(headerRow),
                            html.tbody.children(bodyRows),
                          ),
                      ),
                },
              },
            )
              .attr("dir", "auto")
              .class("space-y-3 wrap-break-word")
              .onMount(followLinks({ changesAddress: true })),
            read.cut &&
              h.p
                .key("cut")
                .class("border-t border-line pt-4 text-ink-muted")
                .children(
                  "This is the first part of the document. ",
                  standaloneFrom
                    ? openInLibrary(h, standaloneFrom)
                    : previewAdvice.dashboard.readRest,
                ),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadOfficeFile.layer));
