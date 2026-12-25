import { Schema } from "effect";

import { decodedAddress } from "#/ui/decodedAddress.ts";

import { plainText, walkMarkdown } from "./walkMarkdown.ts";

import type { Markdown } from "effect/ui/html";

export const DocumentHeading = Schema.Struct({
  level: Schema.Literals([1, 2, 3, 4, 5, 6]),
  words: Schema.String,
  id: Schema.String,
});
export type DocumentHeading = typeof DocumentHeading.Type;

export const documentAnchor = "doc";

const headingId = (slug: string) => `${documentAnchor}-${slug}`;

const slugOf = (words: string) =>
  words
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replaceAll(" ", "-");

export const headingLinkedBy = (url: string) =>
  url.startsWith("#") ? headingId(decodedAddress(url.slice(1)).toLowerCase()) : null;

export function documentHeadings({ blocks }: Markdown.Document): ReadonlyArray<DocumentHeading> {
  const headings: Array<DocumentHeading> = [];
  const repeats = new Map<string, number>();

  for (const node of walkMarkdown(blocks)) {
    if (node._tag === "Heading") {
      const words = plainText(node.content);
      const plain = slugOf(words);
      let slug = plain;

      while (repeats.has(slug)) {
        const repeat = (repeats.get(plain) ?? 0) + 1;
        repeats.set(plain, repeat);
        slug = `${plain}-${repeat}`;
      }

      repeats.set(slug, 0);
      headings.push({ level: node.level, words, id: headingId(slug) });
    }
  }

  return headings;
}
