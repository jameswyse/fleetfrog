import { Effect } from "effect";

import type { EmojiCodes } from "./readMarkdown.ts";

const code = /:([+\w-]+):/g;
const noCharacters: EmojiCodes = {};

const allCharacters = Effect.promise(() =>
  import("markdown-it-emoji/lib/data/full.mjs").then(
    (table) => table.default,
    () => noCharacters,
  ),
);

export function readEmojiCodes(source: string): Effect.Effect<EmojiCodes> {
  const names = new Set(Array.from(source.matchAll(code), ([, name]) => name));

  return names.size === 0
    ? Effect.succeed(noCharacters)
    : Effect.map(allCharacters, (characters) =>
        Object.fromEntries(Object.entries(characters).filter(([name]) => names.has(name))),
      );
}
