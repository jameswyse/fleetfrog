import { Schema } from "effect";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const EditedLine = Schema.Struct({
  kind: Schema.Literals(["same", "removed", "added", "skipped"]),
  text: Schema.String,
});
export type EditedLine = typeof EditedLine.Type;

type EditedKind = EditedLine["kind"];

const lineLooks = {
  same: "before:text-ink-muted before:content-[attr(data-line)]",
  removed: "bg-deleted/12 before:text-deleted before:content-[attr(data-line)_'−']",
  added: "bg-inserted/12 before:text-inserted before:content-[attr(data-line)_'+']",
  skipped: "text-ink-muted before:content-[attr(data-line)_'⋯']",
} satisfies Record<EditedKind, string>;

const lineClass =
  "relative block min-h-[1lh] ps-[calc(var(--numbers,0)*1ch+2rem)] pe-3 no-underline before:absolute before:start-3 before:whitespace-pre ";

const count = (lines: ReadonlyArray<{ readonly kind: EditedKind }>, kind: EditedKind) =>
  lines.filter((line) => line.kind === kind).length;

export function editedLines<M>(
  h: Html.H<M>,
  lines: ReadonlyArray<{
    readonly kind: EditedKind;
    readonly content: View.Children<M, never>;
    readonly number?: number | null;
  }>,
) {
  const highest = lines.reduce((most, { number }) => Math.max(most, number ?? 0), 0);
  const digits = highest === 0 ? 0 : String(highest).length;
  const elements = { same: h.span, removed: h.del, added: h.ins, skipped: h.span };

  return lines.map(({ kind, content, number }, index) =>
    elements[kind]
      .key(String(index))
      .attr("data-line", digits === 0 ? undefined : `${number ?? ""}`.padStart(digits) + " ")
      .class(lineClass + lineLooks[kind])
      .style(digits === 0 ? {} : { "--numbers": String(digits + 1) })
      .children(content),
  );
}

export function editCounts<M>(h: Html.H<M>, lines: ReadonlyArray<{ readonly kind: EditedKind }>) {
  const added = count(lines, "added");
  const removed = count(lines, "removed");

  return h.span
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
    );
}
