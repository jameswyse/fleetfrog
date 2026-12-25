import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

type EditedKind = "same" | "removed" | "added" | "skipped";

const lineLooks = {
  same: "",
  removed: "bg-deleted/12 before:text-deleted before:content-['−']",
  added: "bg-inserted/12 before:text-inserted before:content-['+']",
  skipped: "text-ink-muted before:content-['⋯']",
} satisfies Record<EditedKind, string>;

const lineClass =
  "relative block min-h-[1lh] ps-8 pe-3 no-underline before:absolute before:start-3 before:font-semibold ";

const numberedClass =
  "relative block min-h-[1lh] ps-[calc(var(--digits)*1ch+2.5rem)] pe-3 no-underline before:absolute before:start-[calc(var(--digits)*1ch+1.25rem)] before:font-semibold after:absolute after:start-3 after:top-0 after:w-[calc(var(--digits)*1ch)] after:text-end after:text-ink-muted after:tabular-nums after:content-[attr(data-line)] ";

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
  const layout = highest === 0 ? lineClass : numberedClass;
  const elements = { same: h.span, removed: h.del, added: h.ins, skipped: h.span };

  return lines.map(({ kind, content, number }, index) =>
    elements[kind]
      .key(String(index))
      .attr("data-line", number ? String(number) : undefined)
      .class(layout + lineLooks[kind])
      .style(highest === 0 ? {} : { "--digits": String(String(highest).length) })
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
