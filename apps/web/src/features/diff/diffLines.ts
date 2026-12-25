import { fewestEdits } from "./fewestEdits.ts";
import { pairInOrder } from "./pairSame.ts";

type Lines = ReadonlyArray<string>;
type Match = readonly [before: number, after: number];

export type LineChange =
  | { readonly kind: "same"; readonly before: number; readonly after: number }
  | { readonly kind: "removed"; readonly before: number }
  | { readonly kind: "added"; readonly after: number };

const mostCompared = 20_000_000;

function sharedStart(before: Lines, after: Lines) {
  const shortest = Math.min(before.length, after.length);
  let count = 0;

  while (count < shortest && before[count] === after[count]) {
    count++;
  }

  return count;
}

function longestShared(before: Lines, after: Lines) {
  const ids = new Map(before.map((line, index) => [line, index]));
  const oldIds = Int32Array.from(before, (line) => ids.get(line) ?? 0);
  const newIds = Int32Array.from(after, (line) => ids.get(line) ?? -1);
  const width = after.length + 1;
  const lengths = new Uint16Array((before.length + 1) * width);

  for (let left = before.length - 1; left >= 0; left--) {
    for (let right = after.length - 1; right >= 0; right--) {
      const at = left * width + right;

      lengths[at] =
        oldIds[left] === newIds[right]
          ? (lengths[at + width + 1] ?? 0) + 1
          : Math.max(lengths[at + width] ?? 0, lengths[at + 1] ?? 0);
    }
  }

  return (left: number, right: number) => lengths[left * width + right] ?? 0;
}

const uniqueMatches = (before: Lines, after: Lines) =>
  Array.from(pairInOrder(before, after), ([now, then]): Match => [then, now]).toSorted(
    ([left], [right]) => left - right,
  );

function matchLines(before: Lines, after: Lines): ReadonlyArray<Match> {
  if (before.length * after.length > mostCompared) {
    return fewestEdits(before, after) ?? uniqueMatches(before, after);
  }

  const shared = longestShared(before, after);
  const matches: Match[] = [];
  let left = 0;
  let right = 0;

  while (left < before.length && right < after.length) {
    if (before[left] === after[right]) {
      matches.push([left++, right++]);
    } else if (shared(left + 1, right) >= shared(left, right + 1)) {
      left++;
    } else {
      right++;
    }
  }

  return matches;
}

function changedSpan(before: Lines, after: Lines) {
  const start = sharedStart(before, after);
  const end = sharedStart(before.slice(start).toReversed(), after.slice(start).toReversed());

  return { start, end };
}

export function pairsToCompare(before: Lines, after: Lines) {
  const { start, end } = changedSpan(before, after);

  return (before.length - start - end) * (after.length - start - end);
}

export function diffLines(before: Lines, after: Lines): ReadonlyArray<LineChange> {
  const { start, end } = changedSpan(before, after);
  const oldLines = before.slice(start, before.length - end);
  const newLines = after.slice(start, after.length - end);
  const changes: LineChange[] = [];
  let left = 0;
  let right = 0;

  const changeUntil = ([oldLine, newLine]: Match) => {
    while (left < oldLine) {
      changes.push({ kind: "removed", before: left++ });
    }

    while (right < newLine) {
      changes.push({ kind: "added", after: right++ });
    }
  };

  const keep = (count: number) => {
    for (let index = 0; index < count; index++) {
      changes.push({ kind: "same", before: left++, after: right++ });
    }
  };

  keep(start);

  for (const [oldLine, newLine] of matchLines(oldLines, newLines)) {
    changeUntil([start + oldLine, start + newLine]);
    keep(1);
  }

  changeUntil([before.length - end, after.length - end]);
  keep(end);

  return changes;
}
