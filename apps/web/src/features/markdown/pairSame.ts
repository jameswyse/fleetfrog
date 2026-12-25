function onlyPlaces(descriptions: ReadonlyArray<string>) {
  const places = new Map<string, number | null>();

  descriptions.forEach((description, place) => {
    places.set(description, places.has(description) ? null : place);
  });

  return places;
}

export function pairSame<Part>(
  before: ReadonlyArray<Part>,
  after: ReadonlyArray<Part>,
  describe: (part: Part) => string,
) {
  const old = before.map(describe);
  const current = after.map(describe);
  const pairs = new Map<number, number>();
  const taken = new Set<number>();

  const extend = (index: number, place: number, step: 1 | -1) => {
    let now = index + step;
    let then = place + step;

    while (
      current[now] !== undefined &&
      current[now] === old[then] &&
      !pairs.has(now) &&
      !taken.has(then)
    ) {
      pairs.set(now, then);
      taken.add(then);
      now += step;
      then += step;
    }
  };

  const oldPlaces = onlyPlaces(old);

  for (const [description, index] of onlyPlaces(current)) {
    const place = oldPlaces.get(description) ?? null;

    if (index !== null && place !== null) {
      pairs.set(index, place);
      taken.add(place);
    }
  }

  const certain = Array.from(pairs);
  certain.forEach(([index, place]) => extend(index, place, -1));
  certain.forEach(([index, place]) => extend(index, place, 1));
  extend(-1, -1, 1);
  extend(current.length, old.length, -1);

  return pairs;
}
