type Pair = readonly [now: number, then: number];

function onlyPlaces(descriptions: ReadonlyArray<string>, places: ReadonlyArray<number>) {
  const only = new Map<string, number | null>();

  for (const place of places) {
    const description = descriptions[place];

    if (description !== undefined) {
      only.set(description, only.has(description) ? null : place);
    }
  }

  return only;
}

function longestInOrder(pairs: ReadonlyArray<Pair>) {
  interface Chain {
    readonly pair: Pair;
    readonly before: Chain | undefined;
  }

  const chains: Array<Chain> = [];

  for (const pair of pairs) {
    let low = 0;
    let high = chains.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if ((chains[middle]?.pair[1] ?? 0) < pair[1]) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    chains[low] = { pair, before: chains[low - 1] };
  }

  const longest: Array<Pair> = [];

  for (let chain = chains.at(-1); chain !== undefined; chain = chain.before) {
    longest.push(chain.pair);
  }

  return longest.toReversed();
}

const placesBetween = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

const certainlySame =
  (old: ReadonlyArray<string>, current: ReadonlyArray<string>) =>
  (now: ReadonlyArray<number>, then: ReadonlyArray<number>) => {
    const oldPlaces = onlyPlaces(old, then);

    return Array.from(onlyPlaces(current, now)).flatMap(([description, index]): Array<Pair> => {
      const place = oldPlaces.get(description) ?? null;

      return index === null || place === null ? [] : [[index, place]];
    });
  };

export function pairInOrder(old: ReadonlyArray<string>, current: ReadonlyArray<string>) {
  const pairs = new Map<number, number>();
  const certainPairs = certainlySame(old, current);

  const pairBetween = ([nowFrom, thenFrom]: Pair, [nowTo, thenTo]: Pair) => {
    let [nowStart, thenStart, nowEnd, thenEnd] = [nowFrom, thenFrom, nowTo, thenTo];
    const some = () => nowStart < nowEnd && thenStart < thenEnd;

    while (some() && current[nowStart] === old[thenStart]) {
      pairs.set(nowStart, thenStart);
      nowStart += 1;
      thenStart += 1;
    }

    while (some() && current[nowEnd - 1] === old[thenEnd - 1]) {
      nowEnd -= 1;
      thenEnd -= 1;
      pairs.set(nowEnd, thenEnd);
    }

    if (!some()) {
      return;
    }

    const certain = longestInOrder(
      certainPairs(placesBetween(nowStart, nowEnd), placesBetween(thenStart, thenEnd)),
    );

    if (certain.length === 0) {
      return;
    }

    for (const [now, then] of certain) {
      pairs.set(now, then);
      pairBetween([nowStart, thenStart], [now, then]);
      nowStart = now + 1;
      thenStart = then + 1;
    }

    pairBetween([nowStart, thenStart], [nowEnd, thenEnd]);
  };

  pairBetween([0, 0], [current.length, old.length]);

  return pairs;
}

export function pairSame<Part>(
  before: ReadonlyArray<Part>,
  after: ReadonlyArray<Part>,
  describe: (part: Part) => string,
) {
  const old = before.map(describe);
  const current = after.map(describe);
  const pairs = pairInOrder(old, current);
  const taken = new Set(pairs.values());

  const moved = certainlySame(old, current)(
    placesBetween(0, current.length).filter((now) => !pairs.has(now)),
    placesBetween(0, old.length).filter((then) => !taken.has(then)),
  );

  moved.forEach(([now, then]) => pairs.set(now, then));

  return pairs;
}
