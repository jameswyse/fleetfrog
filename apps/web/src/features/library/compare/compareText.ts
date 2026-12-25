import { Schema } from "effect";

import { diffLines } from "../../diff/diffLines.ts";
import { linesIn } from "../preview/changedText.ts";

const Mark = Schema.Struct({ from: Schema.Int, to: Schema.Int });
type Mark = typeof Mark.Type;

export const ComparedLine = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["same", "removed", "added"]),
    text: Schema.String,
    marks: Schema.Array(Mark),
  }),
  Schema.Struct({ kind: Schema.Literal("skipped"), count: Schema.Int }),
]);
export type ComparedLine = typeof ComparedLine.Type;

type Lines = ReadonlyArray<string>;
type Marks = ReadonlyArray<Mark>;

const linesAround = 3;
const mostWordPairs = 1_000_000;
const leastShared = 0.4;

const plainLines = (text: string) => linesIn(text).map((line) => line.replace(/\r?\n$/u, ""));

const wordsIn = (text: string): Lines =>
  text.match(/\s+|[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu) ?? [];

const evenlySpaced = (word: string) => (word.trim() === "" ? " " : word);

const lettersIn = (words: Lines) =>
  words.reduce((sum, word) => sum + (word.trim() === "" ? 0 : word.length), 0);

function markPlaces(words: Lines, changed: ReadonlySet<number>) {
  const marks: Array<{ from: number; to: number }> = [];
  let from = 0;

  words.forEach((word, index) => {
    const to = from + word.length;
    const last = marks.at(-1);

    const joins =
      changed.has(index) ||
      (changed.has(index - 1) && changed.has(index + 1) && word.trim() === "");

    if (joins && last?.to === from) {
      last.to = to;
    } else if (joins) {
      marks.push({ from, to });
    }

    from = to;
  });

  return marks;
}

function splitMarks(lines: Lines, marks: Marks): ReadonlyArray<Marks> {
  let start = 0;
  let next = 0;

  return lines.map((line) => {
    const end = start + line.length;
    const own: Array<Mark> = [];

    for (let mark = marks[next]; mark !== undefined && mark.from <= end; mark = marks[next]) {
      const from = Math.max(mark.from, start);
      const to = Math.min(mark.to, end);

      if (from < to) {
        own.push({ from: from - start, to: to - start });
      }

      if (mark.to > end) {
        break;
      }

      next += 1;
    }

    start = end + 1;

    return own;
  });
}

function markWords(removed: Lines, added: Lines) {
  const before = wordsIn(removed.join("\n"));
  const after = wordsIn(added.join("\n"));
  const none = { removed: removed.map(() => []), added: added.map(() => []) };

  if (before.length * after.length > mostWordPairs) {
    return none;
  }

  const changes = diffLines(before.map(evenlySpaced), after.map(evenlySpaced));

  const shared = lettersIn(
    changes.flatMap((change) => (change.kind === "same" ? [before[change.before] ?? ""] : [])),
  );

  if (shared < leastShared * Math.max(lettersIn(before), lettersIn(after))) {
    return none;
  }

  const gone = changes.flatMap((change) => (change.kind === "removed" ? [change.before] : []));
  const fresh = changes.flatMap((change) => (change.kind === "added" ? [change.after] : []));

  return {
    removed: splitMarks(removed, markPlaces(before, new Set(gone))),
    added: splitMarks(added, markPlaces(after, new Set(fresh))),
  };
}

export function compareText(before: string, after: string): ReadonlyArray<ComparedLine> {
  const oldLines = plainLines(before);
  const newLines = plainLines(after);
  const compared: Array<ComparedLine> = [];
  let same: Array<string> = [];
  let removed: Array<string> = [];
  let added: Array<string> = [];

  const pushLines = (
    kind: "same" | "removed" | "added",
    lines: Lines,
    marks?: ReadonlyArray<Marks>,
  ) => lines.forEach((text, index) => compared.push({ kind, text, marks: marks?.[index] ?? [] }));

  const pushSame = (isLast: boolean) => {
    const head = compared.length === 0 ? 0 : linesAround;
    const tail = isLast ? 0 : linesAround;
    const count = same.length - head - tail;

    if (count > 1) {
      pushLines("same", same.slice(0, head));
      compared.push({ kind: "skipped", count });
      pushLines("same", same.slice(same.length - tail));
    } else {
      pushLines("same", same);
    }

    same = [];
  };

  const pushChanged = () => {
    const marks = markWords(removed, added);
    pushLines("removed", removed, marks.removed);
    pushLines("added", added, marks.added);
    removed = [];
    added = [];
  };

  const changes = diffLines(oldLines, newLines);

  if (changes.every(({ kind }) => kind === "same")) {
    return [];
  }

  for (const change of changes) {
    if (change.kind === "same") {
      if (removed.length + added.length > 0) {
        pushChanged();
      }

      same.push(newLines[change.after] ?? "");
    } else {
      if (same.length > 0) {
        pushSame(false);
      }

      if (change.kind === "removed") {
        removed.push(oldLines[change.before] ?? "");
      } else {
        added.push(newLines[change.after] ?? "");
      }
    }
  }

  if (removed.length + added.length > 0) {
    pushChanged();
  } else {
    pushSame(true);
  }

  return compared;
}
