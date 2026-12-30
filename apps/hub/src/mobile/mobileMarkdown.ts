import { Option } from "effect";
import { MarkdownParser, type Markdown } from "effect/ui/html";

import type { MobileBlock } from "@fleetfrog/protocol/dashboard/mobileV1";

type Block = typeof MobileBlock.Type;
type Span = Block["spans"][number];

function spans(nodes: readonly Markdown.Inline[], marks: Omit<Span, "text"> = {}): Span[] {
  return nodes.flatMap((node): Span[] => {
    switch (node._tag) {
      case "Text":
        return [{ ...marks, text: node.value }];
      case "InlineCode":
        return [{ ...marks, text: node.value, style: "code" }];
      case "HardBreak":
        return [{ ...marks, text: "\n" }];
      case "Image":
        return [{ ...marks, text: node.alt || node.url }];

      case "Link": {
        const href =
          /^https?:\/\//iu.test(node.url) && URL.canParse(node.url) ? node.url : undefined;

        return spans(node.content, href ? { ...marks, href } : marks);
      }

      case "Strong":
      case "Emphasis":
      case "Strikethrough":
        return spans(node.content, { ...marks, style: node._tag.toLowerCase() });
      case "InlineIsland":
        return spans(node.content, marks);
      default:
        return node satisfies never;
    }
  });
}

const plain = (nodes: readonly Markdown.Inline[]) =>
  spans(nodes)
    .map((span) => span.text)
    .join("");

function flatten(nodes: readonly Markdown.Block[], depth = 0, quote = false): Block[] {
  return nodes.flatMap((node): Block[] => {
    const inset = depth ? { depth } : {};

    switch (node._tag) {
      case "Paragraph":
      case "Heading":
        return [
          {
            ...inset,
            kind: quote ? "quote" : node._tag === "Paragraph" ? "paragraph" : "heading",
            spans: spans(node.content),
          },
        ];
      case "CodeBlock":
        return [{ ...inset, kind: "code", spans: [{ text: node.value }] }];
      case "ThematicBreak":
        return [{ kind: "rule", spans: [] }];
      case "Island":
      case "Blockquote":
        return flatten(node.blocks, depth, true);
      case "List":
        return node.items.flatMap((item, index) => {
          const parts = flatten(item.blocks, depth + 1, quote);

          const marker = Option.isSome(item.checked)
            ? item.checked.value
              ? "☑"
              : "☐"
            : node.isOrdered
              ? String(Option.getOrElse(node.startNumber, () => 1) + index) + "."
              : "•";

          return parts.map((part, i) => (i === 0 ? { ...part, marker } : part));
        });
      case "Table":
        return [
          {
            ...inset,
            kind: "table",
            spans: [],
            rows: [node.headerRow, ...node.bodyRows].map((row) =>
              row.cells.map((cell) => plain(cell.content)),
            ),
          },
        ];
      default:
        return node satisfies never;
    }
  });
}

export function mobileBlocks(text: string) {
  if (text.length > 32768) {
    return {};
  }

  const blocks = flatten(
    MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document.blocks,
  );

  if (
    !blocks.length ||
    blocks.length > 200 ||
    blocks.some((block) => block.spans.length > 300 || (block.rows?.length ?? 0) > 100)
  ) {
    return {};
  }

  return { blocks };
}

export function mobileTitle(title: string) {
  if (title.length > 1024) {
    return title;
  }

  return title.replace(/`([^`\n]+)`/gu, "$1");
}
