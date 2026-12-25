import { colourEdit } from "../../code/colourCode.ts";
import { editCounts, editedLines } from "../../diff/editedLines.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { FileEdit } from "./readToolInput.ts";

const actionNames = {
  changed: null,
  created: "New file",
  deleted: "Deleted file",
} satisfies Record<FileEdit["action"], string | null>;

export function fileEdit<M>(
  h: Html.H<M>,
  { action, path, movedTo, lines }: FileEdit,
  {
    textAt,
    show,
    phrase,
  }: {
    readonly phrase: string;
    readonly textAt: (text: number) => string;
    readonly show: (texts: readonly [number, ...number[]]) => View.Children<M, never>;
  },
) {
  const actionName = actionNames[action];

  return h.div
    .class("overflow-hidden rounded-md border border-line bg-fill font-mono text-[0.8125rem]")
    .children(
      h.div
        .attr("dir", "ltr")
        .class("flex flex-wrap items-baseline gap-x-3 px-3 py-1.5 text-ink-muted")
        .children(
          h.span
            .class("min-w-0 wrap-anywhere text-ink")
            .children(path === null ? "Changes" : show([path])),
          movedTo !== null &&
            h.span.class("min-w-0 wrap-anywhere").children("Moved to ", show([movedTo])),
          actionName !== null && h.span.class("font-sans text-xs").children(actionName),
          editCounts(h, lines),
        ),
      lines.length > 0 &&
        h.pre
          .onMount(
            colourEdit({
              lines: lines.map(({ kind, texts: [text] }) => ({ kind, text: textAt(text) })),
              path: path === null ? "" : textAt(path),
              marks: phrase,
            }),
          )
          .attrs({
            dir: "ltr",
            tabindex: "0",
            role: "region",
            "aria-label": path === null ? "Changes" : `Changes to ${textAt(path)}`,
          })
          .class(
            "max-h-96 overflow-auto overscroll-contain border-t border-line py-1 leading-relaxed wrap-anywhere whitespace-pre-wrap -outline-offset-2",
          )
          .children(
            editedLines(
              h,
              lines.map(({ kind, texts, number }) => ({ kind, number, content: show(texts) })),
            ),
          ),
    );
}
