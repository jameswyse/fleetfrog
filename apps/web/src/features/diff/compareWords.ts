import { diffLines, pairsToCompare } from "./diffLines.ts";

type Words = ReadonlyArray<string>;

export const mostWordPairs = 1_000_000;
const leastShared = 0.4;

export const wordsIn = (text: string): Words =>
  text.match(/\s+|[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu) ?? [];

export const isBlank = (word: string) => word.trim() === "";

export const evenlySpaced = (text: string) => text.replace(/\s+/gu, " ");

const lettersIn = (words: Words) =>
  words.reduce((sum, word) => sum + (isBlank(word) ? 0 : word.length), 0);

export function compareWords(
  before: Words,
  after: Words,
  compared: { readonly before: Words; readonly after: Words } = {
    before: before.map(evenlySpaced),
    after: after.map(evenlySpaced),
  },
) {
  if (pairsToCompare(compared.before, compared.after) > mostWordPairs) {
    return null;
  }

  const changes = diffLines(compared.before, compared.after);

  const shared = lettersIn(
    changes.flatMap((change) => (change.kind === "same" ? [before[change.before] ?? ""] : [])),
  );

  return shared < leastShared * Math.max(lettersIn(before), lettersIn(after)) ? null : changes;
}
