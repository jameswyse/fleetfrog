import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { EditLine, FileEdit } from "./readToolInput.ts";

const actionNames = {
  changed: null,
  created: "New file",
  deleted: "Deleted file",
} satisfies Record<FileEdit["action"], string | null>;

const lineLooks = {
  same: "",
  removed: "bg-deleted/12 before:text-deleted before:content-['−']",
  added: "bg-inserted/12 before:text-inserted before:content-['+']",
  skipped: "text-ink-muted before:content-['⋯']",
} satisfies Record<EditLine["kind"], string>;

const lineClass =
  "relative block min-h-[1lh] ps-8 pe-3 no-underline before:absolute before:start-3 before:font-semibold ";

const count = (lines: FileEdit["lines"], kind: EditLine["kind"]) =>
  lines.filter((line) => line.kind === kind).length;

export function fileEdit<M>(
  h: Html.H<M>,
  { action, path, movedTo, lines }: FileEdit,
  {
    textAt,
    show,
  }: {
    readonly textAt: (text: number) => string;
    readonly show: (texts: readonly [number, ...number[]]) => View.Children<M, never>;
  },
) {
  const elements = { same: h.span, removed: h.del, added: h.ins, skipped: h.span };
  const added = count(lines, "added");
  const removed = count(lines, "removed");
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
          h.span
            .class("ms-auto flex gap-2 text-xs tabular-nums")
            .children(
              added > 0 &&
                h.span
                  .class("text-inserted")
                  .children(
                    h.span.attr("aria-hidden", "true").children(`+${added}`),
                    h.span.class("sr-only").children(`${added} added`),
                  ),
              removed > 0 &&
                h.span
                  .class("text-deleted")
                  .children(
                    h.span.attr("aria-hidden", "true").children(`−${removed}`),
                    h.span.class("sr-only").children(`${removed} removed`),
                  ),
            ),
        ),
      lines.length > 0 &&
        h.pre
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
            lines.map(({ kind, texts }, index) =>
              elements[kind]
                .key(String(index))
                .class(lineClass + lineLooks[kind])
                .children(show(texts)),
            ),
          ),
    );
}
