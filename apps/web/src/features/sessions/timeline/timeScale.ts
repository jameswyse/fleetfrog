import type { Span } from "./timeSplit.ts";

export interface TimeScale {
  readonly length: number;
  readonly waits: ReadonlyArray<Wait>;
}

interface Wait {
  readonly start: number;
  readonly end: number;
  readonly drawn: number;
}

const mostOfTheTime = 0.75;
const timesTheNextLongest = 4;
const shareOfTheRest = 0.125;
const mostWaits = 3;

const lengthOf = ({ start, end }: { readonly start: number; readonly end: number }) => end - start;

const drawnLength = ({ length, waits }: TimeScale) =>
  waits.reduce((total, wait) => total - lengthOf(wait) + wait.drawn, length);

export const evenScale = (length: number): TimeScale => ({ length, waits: [] });

export function shortenWaits(steps: ReadonlyArray<Span>, length: number): TimeScale {
  const changes = steps.flatMap(({ start, end }) => [start ?? 0, end ?? start ?? 0]);

  const times = [...new Set([0, ...changes, length])]
    .filter((time) => time >= 0 && time <= length)
    .toSorted((left, right) => left - right);

  const stretches = times
    .slice(1)
    .map((end, index) => ({ start: times[index] ?? 0, end }))
    .toSorted((left, right) => lengthOf(right) - lengthOf(left));

  let waited = 0;

  for (const [index, stretch] of stretches.slice(0, mostWaits).entries()) {
    const next = stretches[index + 1];
    waited += lengthOf(stretch);

    if (next === undefined) {
      break;
    }

    const drawn = Math.max((length - waited) * shareOfTheRest, lengthOf(next));

    if (
      lengthOf(stretch) >= timesTheNextLongest * lengthOf(next) &&
      waited >= mostOfTheTime * length &&
      drawn < lengthOf(stretch)
    ) {
      const waits = stretches
        .slice(0, index + 1)
        .map(({ start, end }) => ({ start, end, drawn }))
        .toSorted((left, right) => left.start - right.start);

      return { length, waits };
    }
  }

  return evenScale(length);
}

export function placeOn(scale: TimeScale, time: number) {
  const saved = scale.waits.reduce((total, { start, end, drawn }) => {
    const waited = Math.min(Math.max(time - start, 0), end - start);

    return total + waited * (1 - drawn / (end - start));
  }, 0);

  return (time - saved) / drawnLength(scale);
}

export function sectionsOf({ length, waits }: TimeScale) {
  return [...waits, { start: length, end: length }].map(({ start }, index) => ({
    start: waits[index - 1]?.end ?? 0,
    end: start,
  }));
}
