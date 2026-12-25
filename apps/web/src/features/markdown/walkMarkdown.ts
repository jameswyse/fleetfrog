import type { Markdown } from "effect/ui/html";

type Node = Markdown.Block | Markdown.Inline;

export function* walkMarkdown(nodes: ReadonlyArray<Node>): Generator<Node> {
  for (const node of nodes) {
    yield node;

    if ("content" in node) {
      yield* walkMarkdown(node.content);
    } else if ("blocks" in node) {
      yield* walkMarkdown(node.blocks);
    } else if (node._tag === "List") {
      for (const { blocks } of node.items) {
        yield* walkMarkdown(blocks);
      }
    } else if (node._tag === "Table") {
      for (const { cells } of [node.headerRow, ...node.bodyRows]) {
        for (const { content } of cells) {
          yield* walkMarkdown(content);
        }
      }
    }
  }
}

export function plainText(content: ReadonlyArray<Markdown.Inline>) {
  let words = "";

  for (const node of walkMarkdown(content)) {
    if (node._tag === "Text" || node._tag === "InlineCode") {
      words += node.value;
    } else if (node._tag === "HardBreak") {
      words += " ";
    } else if (node._tag === "Image") {
      words += node.alt;
    }
  }

  return words.replace(/\s+/g, " ").trim();
}
