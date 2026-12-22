import { Match, Option } from "effect";
import { MarkdownParser } from "effect/ui/html";

import type { Markdown } from "effect/ui/html";

const cutOffLink = /\[([^\]]+)\]\([^()\s]*…$/;

function inlineText(content: ReadonlyArray<Markdown.Inline>): string {
  return content
    .map((inline) =>
      Match.valueTags(inline, {
        Text: ({ value }) => value,
        InlineCode: ({ value }) => value,
        Emphasis: ({ content: words }) => inlineText(words),
        Strong: ({ content: words }) => inlineText(words),
        Strikethrough: ({ content: words }) => inlineText(words),
        Link: ({ content: label }) => inlineText(label),
        Image: ({ alt }) => alt,
        HardBreak: () => " ",
        InlineIsland: () => "",
      }),
    )
    .join("");
}

function blockText(blocks: ReadonlyArray<Markdown.Block>): string {
  return blocks
    .map((block) =>
      Match.valueTags(block, {
        Heading: ({ content }) => inlineText(content),
        Paragraph: ({ content }) => inlineText(content),
        CodeBlock: ({ value }) => value,
        Blockquote: ({ blocks: quoted }) => blockText(quoted),
        List: ({ startNumber, items }) =>
          Option.match(startNumber, { onNone: () => "", onSome: (first) => `${first}. ` }) +
          blockText(items.flatMap((item) => item.blocks)),
        Table: () => "",
        ThematicBreak: () => "",
        Island: () => "",
      }),
    )
    .join(" ");
}

export function plainText(excerpt: string) {
  const { document } = MarkdownParser.parseMarkdownLenient(excerpt.replace(cutOffLink, "$1…"), {
    islands: {},
  });

  return blockText(document.blocks).trim();
}
