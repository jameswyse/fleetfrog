import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";

import { editCounts, editedLines } from "../../diff/editedLines.ts";
import { ComparedFile, ReadChanges, refreshChanges } from "./ReadChanges.ts";

import type { ComparedLine } from "./compareText.ts";

const mostLines = 1_000;

const Message = UiSchema.TaggedEnum({ Toggled: {}, ShowedAll: {}, Retried: {} });

const markLooks = {
  same: "",
  removed: "rounded-xs bg-deleted/25",
  added: "rounded-xs bg-inserted/25",
};

function lineContent<M>(h: Html.H<M>, line: ComparedLine) {
  if (line.kind === "skipped") {
    return [`${line.count.toLocaleString()} unchanged lines`];
  }

  const { kind, text, marks } = line;

  return [
    ...marks.flatMap(({ from, to }, index) => [
      text.slice(marks[index - 1]?.to ?? 0, from),
      h.span.key(String(index)).class(markLooks[kind]).children(text.slice(from, to)),
    ]),
    text.slice(marks.at(-1)?.to ?? 0),
  ];
}

export const ChangedFile = Html.component({
  name: "ChangedFile",
  props: Schema.Struct({
    path: Schema.String,
    earlierPath: Schema.String,
    before: ComparedFile,
    after: ComparedFile,
    startsOpen: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean, all: Schema.Boolean }),
  message: Message,
  queries: {
    changes: {
      query: ReadChanges,
      args: ({ props: { before, after }, model }) => (model.open ? { before, after } : undefined),
    },
  },
})
  .make({
    init: ({ props }) => ({ open: props.startsOpen, all: false }),
    update: {
      Toggled: ($) => $.evolve({ open: (open) => !open }),
      ShowedAll: ($) => $.evolve({ all: true }),
      Retried: ($) => $.run(refreshChanges.make({})),
    },
    view: (h, { open, all }) => {
      const { path, earlierPath } = h.props;
      const { changes } = h.queries;
      const lines = open && AsyncResult.isSuccess(changes) ? changes.value : null;
      const shown = all ? lines : lines?.slice(0, mostLines);

      const note = (text: string) => h.p.class("px-4 py-3 text-ink-muted").children(text);

      const body = () => {
        if (AsyncResult.isFailure(changes)) {
          return Option.getOrNull(AsyncResult.error(changes))?._tag === "TextNotEditable"
            ? note("This file isn’t UTF-8 text, so its lines can’t be compared.")
            : h.div
                .class("flex flex-col items-center gap-3 px-4 py-6 text-center")
                .children(
                  h.p
                    .attr("role", "alert")
                    .children("Couldn’t compare this file. Check your connection and try again."),
                  Button(h, { disabled: changes.waiting, onPress: Message.Retried() }).children(
                    "Try again",
                  ),
                );
        }

        if (!lines || !shown) {
          return paneLoadingMark(h, "min-h-40");
        }

        return lines.length === 0
          ? note("Only its line endings changed.")
          : [
              h.pre
                .key("lines")
                .attrs({ dir: "auto" })
                .class(
                  "py-1 font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap",
                )
                .children(
                  editedLines(
                    h,
                    shown.map((line) => ({ kind: line.kind, content: lineContent(h, line) })),
                  ),
                ),
              shown.length < lines.length &&
                h.div
                  .key("all")
                  .class("border-t border-line px-4 py-2 text-center")
                  .children(
                    Button(h, { tone: "quiet", onPress: Message.ShowedAll() }).children(
                      `Show all ${lines.length.toLocaleString()} lines`,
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
  .pipe(Component.provide(ReadChanges.layer));
