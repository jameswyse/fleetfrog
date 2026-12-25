import { Option } from "effect";
import { Square, SquareCheck } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { codeBlock } from "../code/codeBlock.ts";
import { hasMatch, matchesOf } from "../sessions/highlighted.ts";
import { Diagram } from "./diagram/Diagram.ts";
import { isWebAddress } from "./webAddress.ts";

import type { Html, Markdown } from "effect/ui/html";

import type { Highlighter } from "../sessions/highlighted.ts";

export const inlineCodeClass = "rounded-sm bg-fill-hover px-1 py-0.5 font-mono text-[0.875em]";

const mostDiagramsDrawn = 40;

const alignments = {
  None: "text-start",
  Left: "text-start",
  Center: "text-center",
  Right: "text-end",
} satisfies Record<Markdown.Alignment, string>;

function address<M>(h: Html.H<M>, url: string, { highlight }: Highlighter) {
  return h.span
    .attr("dir", "ltr")
    .class("wrap-anywhere text-ink-muted")
    .children("(", highlight(h, url), ")");
}

export function markdownViews<M>(
  highlighter: Highlighter,
  { drawsDiagrams }: { readonly drawsDiagrams: boolean },
) {
  const { phrase, highlight } = highlighter;
  let diagramsDrawn = 0;

  return {
    Text: (h, { value }) => (phrase === "" ? value : h.span.children(highlight(h, value))),
    InlineCode: (h, { value }) =>
      h.code.attr("dir", "ltr").class(inlineCodeClass).children(highlight(h, value)),
    Link: (h, { url, content: [words] }, content) => {
      const isBare =
        (words?._tag === "Text" && words.value === url) ||
        (words?._tag === "Image" && words.url === url);

      const matchesAddress = !isBare && hasMatch(url, phrase);

      return isWebAddress(url)
        ? h.span.children(
            h.a
              .attrs({ href: url, target: "_blank", rel: "noopener noreferrer" })
              .class("text-accent-text underline underline-offset-2")
              .children(content),
            matchesAddress && [" ", address(h, url, highlighter)],
          )
        : h.details
            .attr("open", matchesAddress ? "" : undefined)
            .class("inline not-open:details-content:hidden open:details-content:inline")
            .children(
              h.summary
                .class(
                  "inline cursor-pointer list-none underline decoration-dotted underline-offset-2",
                )
                .children(content),
              " ",
              address(h, url, highlighter),
            );
    },
    Image: (h, { alt, url }) =>
      h.span.children(
        "Image: ",
        highlight(h, alt || url),
        alt !== "" && [" ", address(h, url, highlighter)],
      ),
    Heading: (h, { level }, content) =>
      (level === 1 ? h.h4 : level === 2 ? h.h5 : h.h6)
        .class("pt-2 font-semibold text-balance first:pt-0 " + (level === 1 ? "text-lg" : ""))
        .children(content),
    Paragraph: (h, _paragraph, content) => h.p.class("whitespace-pre-line").children(content),
    CodeBlock: (h, { value, language, meta }, occurrence) => {
      const info = [...Option.toArray(language), ...Option.toArray(meta)].join(" ");
      const matches = matchesOf(value, phrase);
      const key = `code-${occurrence}`;

      const isDiagram =
        drawsDiagrams && Option.contains(language, "mermaid") && value.trim() !== "";

      if (
        isDiagram &&
        diagramsDrawn < mostDiagramsDrawn &&
        matches.length === 0 &&
        !hasMatch(info, phrase)
      ) {
        diagramsDrawn += 1;

        return Diagram(h, { key, props: { source: value } });
      }

      return codeBlock(
        h,
        {
          code: value,
          language: Option.getOrNull(language),
          info: Option.isNone(language) ? null : h.span.children(highlight(h, info)),
          key,
          matches,
          background: "surface",
        },
        highlight(h, value),
      );
    },
    List: (h, { isOrdered, startNumber }, items) =>
      isOrdered
        ? h.ol
            .attr("start", Option.getOrUndefined(Option.map(startNumber, String)))
            .class("list-decimal space-y-1 ps-6 marker:text-ink-muted")
            .children(items)
        : h.ul.class("list-disc space-y-1 ps-6 marker:text-ink-muted").children(items),
    ListItem: (h, { checked }, blocks) =>
      Option.match(checked, {
        onNone: () => h.li.class("space-y-1").children(blocks),
        onSome: (done) =>
          h.li
            .class("-ms-6 flex list-none gap-2")
            .children(
              Icon(h, done ? SquareCheck : Square, "mt-1 size-4 shrink-0 text-ink-muted"),
              h.span.class("sr-only").children(done ? "Done:" : "To do:"),
              h.div.class("min-w-0 space-y-1").children(blocks),
            ),
      }),
    Blockquote: (h, _blockquote, blocks) =>
      h.blockquote.class("space-y-2 border-s-2 border-line ps-3 text-ink-muted").children(blocks),
    ThematicBreak: (h) => h.hr.class("border-line"),
    Table: (h, _table, headerRow, bodyRows) =>
      h.div
        .attrs({ tabindex: "0", role: "region", "aria-label": "Table" })
        .class("overflow-x-auto overscroll-x-contain")
        .children(
          h.table
            .class("text-sm")
            .children(h.thead.children(headerRow), h.tbody.children(bodyRows)),
        ),
    TableCell: (h, _cell, content, alignment, isHeader) =>
      (isHeader ? h.th : h.td)
        .class(
          `py-1.5 pe-4 align-top ${alignments[alignment]} ${isHeader ? "font-semibold" : "border-t border-line"}`,
        )
        .children(content),
  } satisfies Partial<Markdown.Views<M>>;
}
