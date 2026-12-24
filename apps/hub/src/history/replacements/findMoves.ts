export interface EventIdentity {
  readonly place: string;
  readonly text: string;
}

export interface EventShift {
  readonly from: number;
  readonly by: number;
}

function placesOf(events: readonly EventIdentity[], keyOf: (event: EventIdentity) => string) {
  const places = new Map<string, number[]>();

  for (let ordinal = events.length - 1; ordinal >= 0; ordinal--) {
    const event = events[ordinal];

    if (event) {
      const key = keyOf(event);
      const others = places.get(key);

      if (others) {
        others.push(ordinal);
      } else {
        places.set(key, [ordinal]);
      }
    }
  }

  return (event: EventIdentity, first: number, last: number) => {
    const ordinals = places.get(keyOf(event)) ?? [];

    while ((ordinals.at(-1) ?? first) < first) {
      ordinals.pop();
    }

    const next = ordinals.at(-1);

    return next !== undefined && next <= last ? next : undefined;
  };
}

export function findMoves(
  before: readonly EventIdentity[],
  after: readonly EventIdentity[],
): EventShift[] {
  const nextSame = placesOf(after, ({ place, text }) => `${place} ${text}`);
  const nextWithText = placesOf(after, ({ text }) => text);
  const nextInPlace = placesOf(after, ({ place }) => place);

  const most = after.length - before.length;
  const shifts: EventShift[] = [];
  let by = 0;

  for (const [ordinal, event] of before.entries()) {
    if (by === most) {
      break;
    }

    const first = ordinal + by;
    const last = ordinal + most;

    const now =
      nextSame(event, first, last) ??
      nextWithText(event, first, last) ??
      nextInPlace(event, first, last) ??
      first;

    if (now !== first) {
      by = now - ordinal;
      shifts.push({ from: ordinal, by });
    }
  }

  return shifts;
}
