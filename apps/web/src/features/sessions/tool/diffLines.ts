type Lines = ReadonlyArray<string>;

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
  if (before.length * after.length > mostCompared) {
    return () => 0;
  }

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

const sameLines = (count: number, before: number, after: number): ReadonlyArray<LineChange> =>
  Array.from({ length: count }, (_, index) => ({
    kind: "same",
    before: before + index,
    after: after + index,
  }));

export function diffLines(before: Lines, after: Lines): ReadonlyArray<LineChange> {
  const start = sharedStart(before, after);
  const end = sharedStart(before.slice(start).toReversed(), after.slice(start).toReversed());
  const oldLines = before.slice(start, before.length - end);
  const newLines = after.slice(start, after.length - end);
  const shared = longestShared(oldLines, newLines);
  const changes: LineChange[] = [];
  let left = 0;
  let right = 0;

  while (left < oldLines.length || right < newLines.length) {
    const removes =
      right === newLines.length ||
      (left < oldLines.length && shared(left + 1, right) >= shared(left, right + 1));

    if (oldLines[left] === newLines[right]) {
      changes.push({ kind: "same", before: start + left++, after: start + right++ });
    } else if (removes) {
      changes.push({ kind: "removed", before: start + left++ });
    } else {
      changes.push({ kind: "added", after: start + right++ });
    }
  }

  return [
    ...sameLines(start, 0, 0),
    ...changes,
    ...sameLines(end, before.length - end, after.length - end),
  ];
}
