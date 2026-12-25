import { Array as Arr, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { Button } from "#/ui/Button.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";

import { editCounts } from "../../diff/editedLines.ts";
import { comparedDocument } from "./comparedDocument.ts";
import { comparedLines } from "./comparedLines.ts";
import { ReadChanges, refreshChanges } from "./ReadChanges.ts";
import { ComparedSide, ReadDocuments, refreshDocuments } from "./ReadDocuments.ts";

import type { TextNotEditable } from "../editing/readWholeText.ts";
import type { FileUnread } from "../preview/ReadText.ts";

const linesAtOnce = 1_000;

const Message = UiSchema.TaggedEnum({ Toggled: {}, ShowedMore: {}, Retried: {} });

const textOf = ({ before, after }: Record<"before" | "after", typeof ComparedSide.Type>) => ({
  before: { address: before.file.address, size: before.file.size },
  after: { address: after.file.address, size: after.file.size },
});

export const ChangedFile = Html.component({
  name: "ChangedFile",
  props: Schema.Struct({
    before: ComparedSide,
    after: ComparedSide,
    startsOpen: Schema.Boolean,
    isFormatted: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean, most: Schema.Int }),
  message: Message,
  queries: {
    changes: {
      query: ReadChanges,
      args: ({ props, model }) => (model.open ? textOf(props) : undefined),
    },
    documents: {
      query: ReadDocuments,
      restore: false,
      args: ({ props: { before, after, isFormatted }, model }) =>
        model.open && isFormatted ? { before, after } : undefined,
    },
  },
})
  .make({
    init: ({ props }) => ({ open: props.startsOpen, most: linesAtOnce }),
    update: {
      Toggled: ($) => $.evolve({ open: (open) => !open }),
      ShowedMore: ($) => $.evolve({ most: (most) => most + linesAtOnce }),
      Retried: ($) => {
        const { before, after, isFormatted } = $.props;
        const retried = $.run(refreshChanges.make(textOf($.props)));

        return isFormatted ? retried.run(refreshDocuments.make({ before, after })) : retried;
      },
    },
    view: (h, { open, most }) => {
      const { before, after, isFormatted } = h.props;
      const [path, earlierPath] = [after.file.path, before.file.path];
      const { changes, documents } = h.queries;

      const read: AsyncResult.AsyncResult<unknown, FileUnread | TextNotEditable> = isFormatted
        ? documents
        : changes;

      const lines = open && AsyncResult.isSuccess(changes) ? changes.value : null;
      const shown = lines?.slice(0, most);

      const note = (text: string) => h.p.class("px-4 py-3 text-ink-muted").children(text);

      const body = () => {
        if (AsyncResult.isFailure(read)) {
          return Option.getOrNull(AsyncResult.error(read))?._tag === "TextNotEditable"
            ? note("This file isn’t UTF-8 text, so it can’t be compared.")
            : h.div
                .class("flex flex-col items-center gap-3 px-4 py-6 text-center")
                .children(
                  h.p
                    .attr("role", "alert")
                    .children("Couldn’t compare this file. Check your connection and try again."),
                  Button(h, { disabled: read.waiting, onPress: Message.Retried() }).children(
                    "Try again",
                  ),
                );
        }

        const loading = h.div
          .key("loading")
          .class("min-h-svh")
          .children(PanelLoading(h, "Comparing…"));

        if (isFormatted) {
          if (!AsyncResult.isSuccess(documents)) {
            return loading;
          }

          return documents.value.compared.isSame
            ? note("These versions look the same when formatted.")
            : h.div
                .key("document")
                .class(
                  "mx-auto max-w-3xl px-5 py-6 text-[0.9375rem] leading-relaxed max-xs:px-3 sm:px-8",
                )
                .children(
                  comparedDocument(h, documents.value, { before: earlierPath, after: path }),
                );
        }

        if (!lines || !shown) {
          return loading;
        }

        return lines.length === 0
          ? note("Only its line endings changed.")
          : [
              ...Arr.chunksOf(shown, linesAtOnce).map((batch, index) =>
                h.pre
                  .key(`lines:${index}`)
                  .attrs({ dir: "auto", tabindex: "-1" })
                  .class(
                    "font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap first:pt-1 last:pb-1",
                  )
                  .children(comparedLines(h, batch)),
              ),
              shown.length < lines.length &&
                h.div
                  .key("more")
                  .onMount(focusNewRows({ rows: ":scope > pre" }))
                  .class("border-t border-line px-4 py-2 text-center")
                  .children(
                    Button(h, { tone: "quiet", onPress: Message.ShowedMore() }).children(
                      `Show ${plural(Math.min(lines.length - shown.length, linesAtOnce), "more line")}`,
                    ),
                  ),
            ];
      };

      return h.section.attr("aria-label", path).children(
        h.div.class(open ? titleHeading : titleHeading + " rounded-b-xl border-b").children(
          h.h2.class("min-w-0 flex-1 font-semibold").children(
            h.button
              .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
              .on("click", Message.Toggled())
              .class("flex min-h-9 w-full min-w-0 items-center gap-2.5 text-start")
              .children(
                Icon(h, ChevronDown, "size-4 shrink-0 " + (open ? "" : "-rotate-90 rtl:rotate-90")),
                h.span
                  .attr("dir", "auto")
                  .class("min-w-0 wrap-anywhere")
                  .children(path === earlierPath ? path : `${path}, renamed from ${earlierPath}`),
              ),
          ),
          lines && editCounts(h, lines),
        ),
        open && h.div.class(sectionBody + " text-sm").children(body()),
      );
    },
  })
  .pipe(Component.provide([ReadChanges.layer, ReadDocuments.layer]));
