export function pairSame<Part>(
  before: ReadonlyArray<Part>,
  after: ReadonlyArray<Part>,
  describe: (part: Part) => string,
) {
  const same = (left: Part | undefined, right: Part | undefined) =>
    left !== undefined && right !== undefined && describe(left) === describe(right);

  const pairs = new Map<number, number>();
  let start = 0;
  let end = 0;

  while (same(before[start], after[start])) {
    pairs.set(start, start);
    start += 1;
  }

  while (
    end < Math.min(before.length, after.length) - start &&
    same(before[before.length - 1 - end], after[after.length - 1 - end])
  ) {
    end += 1;
    pairs.set(after.length - end, before.length - end);
  }

  const places = new Map<string, Array<number>>();

  for (let index = before.length - end - 1; index >= start; index -= 1) {
    const part = before[index];

    if (part !== undefined) {
      const description = describe(part);
      const found = places.get(description);

      if (found === undefined) {
        places.set(description, [index]);
      } else {
        found.push(index);
      }
    }
  }

  for (let index = start; index < after.length - end; index += 1) {
    const part = after[index];
    const place = part === undefined ? undefined : places.get(describe(part))?.pop();

    if (place !== undefined) {
      pairs.set(index, place);
    }
  }

  return pairs;
}
