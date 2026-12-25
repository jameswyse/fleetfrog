import { Schema } from "effect";

import { snippetMargin } from "../history/searchText.ts";

export const FoundFile = Schema.Struct({
  version: Schema.Int,
  path: Schema.String,
  term: Schema.String,
  offset: Schema.NullOr(Schema.Int),
  snippet: Schema.NullOr(Schema.String),
});
type FoundFile = typeof FoundFile.Type;

const lastOf = (lines: ReadonlyArray<string>) => lines.at(-1) ?? "";

export function matchingLine({ term, offset, snippet }: FoundFile) {
  if (offset === null || snippet === null) {
    return null;
  }

  const characters = Array.from(snippet);
  const from = Math.min(offset, snippetMargin);
  const to = from + Array.from(term).length;
  const before = characters.slice(0, from).join("").split("\n");
  const [after = "", ...below] = characters.slice(to).join("").split("\n");
  const cutBefore = offset > snippetMargin && before.length === 1;
  const cutAfter = characters.length - to >= snippetMargin && below.length === 0;

  return [
    cutBefore ? lastOf(before).replace(/^(?:\S*\s+)?/u, "…") : lastOf(before),
    characters.slice(from, to).join("").replaceAll("\n", " "),
    cutAfter ? after.replace(/(?:\s+\S*)?$/u, "…") : after,
  ]
    .join("")
    .trim();
}
