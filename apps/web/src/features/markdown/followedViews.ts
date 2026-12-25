import { Html } from "effect/ui/html";

import type { View } from "effect/ui";
import type { Markdown } from "effect/ui/html";

import type { FollowedDocument, KeyedPart } from "./followBlocks.ts";

export const changedMark = "data-changed";

export const changedOn = (revision: number) => (revision % 2 === 0 ? "even" : "odd");

interface BlockViews<M> {
  readonly views: Partial<Markdown.Views<M>>;
  readonly islands: Markdown.Islands<M>;
}

export function followedViews<M>(
  { keys, changed, revision }: FollowedDocument,
  views: Markdown.Views<M>,
  islands: Markdown.Islands<M>,
): BlockViews<M> {
  const isElement = (
    content: View.Content<M>,
  ): content is Html.VoidElement<M, never, object, Element> => content instanceof Html.VoidElement;

  const marked = (block: KeyedPart, content: View.Content<M>): View.Content<M> => {
    const key = keys.get(block);

    return key === undefined || !isElement(content)
      ? content
      : content
          .key(String(key))
          .attr(changedMark, changed.has(key) ? changedOn(revision) : undefined);
  };

  return {
    views: {
      ...views,
      Heading: (h, node, content) => marked(node, views.Heading(h, node, content)),
      Paragraph: (h, node, content) => marked(node, views.Paragraph(h, node, content)),
      CodeBlock: (h, node, occurrence) =>
        marked(node, h.div.children(views.CodeBlock(h, node, keys.get(node) ?? occurrence))),
      List: (h, node, items) => marked(node, views.List(h, node, items)),
      ListItem: (h, node, blocks) => marked(node, views.ListItem(h, node, blocks)),
      Blockquote: (h, node, blocks) => marked(node, views.Blockquote(h, node, blocks)),
      ThematicBreak: (h, node) => marked(node, views.ThematicBreak(h, node)),
      Table: (h, node, header, rows) => marked(node, views.Table(h, node, header, rows)),
    },
    islands: Object.fromEntries(
      Object.entries(islands).map(([name, view]): [string, Markdown.IslandView<M>] => [
        name,
        (h, attributes, content, occurrence) => {
          const drawn = view(h, attributes, content, occurrence);

          return drawn && marked(attributes, drawn);
        },
      ]),
    ),
  };
}
