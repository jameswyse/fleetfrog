import { Option, Redacted, Schema } from "effect";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { Square, SquareCheck } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { hasMatch, highlighted } from "./highlighted.ts";
import { revealMatch } from "./revealMatch.ts";
import { SearchText } from "./sessionQueries.ts";

const isWebAddress = (url: string) => /^https?:\/\//i.test(url);

const codeClass = "rounded-sm bg-fill-hover px-1 py-0.5 font-mono text-[0.875em]";

const alignments = {
  None: "text-start",
  Left: "text-start",
  Center: "text-center",
  Right: "text-end",
} satisfies Record<Markdown.Alignment, string>;

function address<M>(h: Html.H<M>, url: string, phrase: string) {
  return h.span
    .attr("dir", "ltr")
    .class("wrap-anywhere text-ink-muted")
    .children("(", highlighted(h, url, phrase), ")");
}

const views = <M>(phrase: string): Partial<Markdown.Views<M>> => ({
  Text: (h, { value }) => (phrase === "" ? value : h.span.children(highlighted(h, value, phrase))),
  InlineCode: (h, { value }) =>
    h.code
      .attr("dir", "ltr")
      .class(codeClass)
      .children(highlighted(h, value, phrase)),
  Link: (h, { url, content: label }, content) => {
    const matchesOnlyAddress =
      hasMatch(url, phrase) &&
      !label.some((inline) => "value" in inline && hasMatch(inline.value, phrase));

    return isWebAddress(url)
      ? h.span.children(
          h.a
            .attrs({ href: url, target: "_blank", rel: "noopener noreferrer" })
            .class("text-accent-text underline underline-offset-2")
            .children(content),
          matchesOnlyAddress && [" ", address(h, url, phrase)],
        )
      : h.details
          .attr("open", matchesOnlyAddress ? "" : undefined)
          .class("inline details-content:inline")
          .children(
            h.summary
              .class(
                "inline cursor-pointer list-none underline decoration-dotted underline-offset-2",
              )
              .children(content),
            " ",
            address(h, url, phrase),
          );
  },
  Image: (h, { alt, url }) =>
    h.span.children(
      "Image: ",
      highlighted(h, alt || url, phrase),
      alt !== "" && [" ", address(h, url, phrase)],
    ),
  Heading: (h, { level }, content) =>
    (level === 1 ? h.h4 : level === 2 ? h.h5 : h.h6)
      .class("pt-2 font-semibold text-balance first:pt-0 " + (level === 1 ? "text-lg" : ""))
      .children(content),
  Paragraph: (h, _paragraph, content) => h.p.class("whitespace-pre-line").children(content),
  CodeBlock: (h, { value }) =>
    h.pre
      .attrs({ dir: "ltr", tabindex: "0", role: "region", "aria-label": "Code" })
      .class(
        "overflow-x-auto overscroll-x-contain rounded-md border border-line bg-surface p-3 font-mono text-[0.8125rem] leading-relaxed",
      )
      .children(h.code.children(highlighted(h, value, phrase))),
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
        h.table.class("text-sm").children(h.thead.children(headerRow), h.tbody.children(bodyRows)),
      ),
  TableCell: (h, _cell, content, alignment, isHeader) =>
    (isHeader ? h.th : h.td)
      .class(
        `py-1.5 pe-4 align-top ${alignments[alignment]} ${isHeader ? "font-semibold" : "border-t border-line"}`,
      )
      .children(content),
});

export const FormattedReply = Html.component({
  name: "FormattedReply",
  props: Schema.Struct({ body: Schema.String, text: SearchText, wanted: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  restore: false,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, wanted } = h.props;
    const { document } = MarkdownParser.parseMarkdownLenient(body, { islands: {} });
    const phrase = Redacted.value(text).trim();

    return Markdown.view(h, document, { views: views(phrase) })
      .onMount(revealMatch({ wanted }))
      .attr("dir", "auto")
      .class("space-y-3 wrap-break-word");
  },
});
