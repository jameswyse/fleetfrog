export interface ChangedText {
  readonly from: number;
  readonly to: number;
}

export function changedText(before: string, after: string): ChangedText {
  const shortest = Math.min(before.length, after.length);
  let same = 0;

  while (same < shortest && before[same] === after[same]) {
    same += 1;
  }

  if (same === before.length && same === after.length) {
    return { from: same, to: same };
  }

  const from = after.lastIndexOf("\n", same - 1) + 1;
  let end = 0;

  while (
    end < shortest - from &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }

  const to = after.length - end;

  if (to === from || after[to - 1] === "\n") {
    return { from, to };
  }

  const lineEnd = after.indexOf("\n", to);

  return { from, to: lineEnd === -1 ? after.length : lineEnd + 1 };
}
