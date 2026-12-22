import { Match, Option } from "effect";
import { MarkdownParser } from "effect/ui/html";

import type { Markdown } from "effect/ui/html";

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
          items
            .map((item, index) => {
              const place = Option.map(startNumber, (first) => `${first + index}.`);
              const task = Option.map(item.checked, (done) => (done ? "Done:" : "To do:"));

              const marker = Option.getOrElse(
                Option.orElse(task, () => place),
                () => "•",
              );

              return `${marker} ${blockText(item.blocks)}`;
            })
            .join(" "),
        Table: ({ headerRow, bodyRows }) =>
          [headerRow, ...bodyRows]
            .flatMap(({ cells }) => cells.map(({ content }) => inlineText(content)))
            .join(" "),
        ThematicBreak: () => "",
        Island: () => "",
      }),
    )
    .join(" ");
}

export function markdownText(source: string) {
  return blockText(MarkdownParser.parseMarkdownLenient(source, { islands: {} }).document.blocks);
}
