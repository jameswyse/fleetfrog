type Lines = ReadonlyArray<string>;
type Match = readonly [before: number, after: number];

const mostEdits = 1_000;

export function fewestEdits(before: Lines, after: Lines) {
  const middle = mostEdits + 1;
  const furthest = new Int32Array(2 * middle + 1);
  const rounds: Array<Int32Array> = [];

  const startOf = (reached: Int32Array, center: number, shift: number, edits: number) => {
    const inserted = reached[center + shift + 1] ?? 0;
    const removed = (reached[center + shift - 1] ?? 0) + 1;

    return shift === -edits || (shift !== edits && removed <= inserted)
      ? { from: shift + 1, left: inserted }
      : { from: shift - 1, left: removed };
  };

  const matchesBack = () => {
    const matches: Match[] = [];
    let left = before.length;
    let right = after.length;

    for (let edits = rounds.length - 1; edits >= 0; edits--) {
      const start = startOf(rounds[edits] ?? furthest, edits + 1, left - right, edits);

      while (left > start.left) {
        matches.push([--left, --right]);
      }

      const wasRemoved = start.from < left - right;
      left -= wasRemoved ? 1 : 0;
      right -= wasRemoved ? 0 : 1;
    }

    return matches.toReversed();
  };

  for (let edits = 0; edits <= mostEdits; edits++) {
    rounds.push(furthest.slice(middle - edits - 1, middle + edits + 2));

    for (let shift = -edits; shift <= edits; shift += 2) {
      let { left } = startOf(furthest, middle, shift, edits);

      while (
        left < before.length &&
        left - shift < after.length &&
        before[left] === after[left - shift]
      ) {
        left++;
      }

      furthest[middle + shift] = left;

      if (left >= before.length && left - shift >= after.length) {
        return matchesBack();
      }
    }
  }

  return null;
}
