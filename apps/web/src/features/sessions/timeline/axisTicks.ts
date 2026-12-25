import { DateTime } from "effect";

import { formatDuration } from "#/ui/formatDuration.ts";

import { placeOn, sectionsOf } from "./timeScale.ts";

import type { TimeScale } from "./timeScale.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;

const roundGaps = [
  ...[1, 2, 5, 10, 20, 30].map((count) => count * second),
  ...[1, 2, 5, 10, 20, 30].map((count) => count * minute),
  ...[1, 2, 3, 6, 12].map((count) => count * hour),
];

export interface AxisTick {
  readonly at: number;
  readonly label: string;
}

const seconds = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
const minutes = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const hours = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const days = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function withoutDayPeriod(format: Intl.DateTimeFormat, at: number) {
  return format
    .formatToParts(at)
    .map(({ type, value }) => (type === "dayPeriod" ? "" : value))
    .join("")
    .trim();
}

function clockLabel(at: number, gap: number) {
  if (gap < hour) {
    return withoutDayPeriod(gap < minute ? seconds : minutes, at);
  }

  return (gap < day ? hours : days).format(at);
}

function gapFor(length: number, mostGaps: number) {
  return (
    roundGaps.find((candidate) => length <= candidate * mostGaps) ??
    Math.ceil(length / mostGaps / day) * day
  );
}

function ticksFrom(first: number, length: number, gap: number) {
  return Array.from(
    { length: Math.floor((length - first) / gap) + 1 },
    (_, index) => first + index * gap,
  );
}

const leastApart = 0.18;
const roomForTheEnd = 0.5;

export function elapsedTicks(scale: TimeScale): ReadonlyArray<AxisTick> {
  const { length, waits } = scale;
  const waited = waits.reduce((total, { start, end }) => total + end - start, 0);
  const gap = gapFor(length - waited, 4);

  const round = sectionsOf(scale).flatMap(({ start, end }) =>
    ticksFrom(Math.ceil(start / gap) * gap, end, gap),
  );

  const labelled = round.map((at) => ({ at, label: at === 0 ? "0" : formatDuration(at) }));
  const lastWait = waits.at(-1);

  if (lastWait === undefined) {
    return labelled;
  }

  const ticks: AxisTick[] = [];

  for (const tick of labelled) {
    const latest = ticks.at(-1);

    if (
      latest === undefined ||
      (tick.label !== latest.label &&
        placeOn(scale, tick.at) - placeOn(scale, latest.at) >= leastApart)
    ) {
      ticks.push(tick);
    }
  }

  if (ticks.some(({ at }) => at >= lastWait.end)) {
    return ticks;
  }

  const end = { at: length, label: formatDuration(length) };

  const before = ticks.filter(
    ({ at, label }) => at === 0 || (label !== end.label && placeOn(scale, at) <= 1 - roomForTheEnd),
  );

  return [...before, end];
}

export function clockTicks(start: number, length: number): ReadonlyArray<AxisTick> {
  const gap = gapFor(length, 3);
  const zone = DateTime.zoneMakeLocal();
  const local = start + DateTime.zonedOffset(DateTime.makeZonedUnsafe(start, { timeZone: zone }));

  return ticksFrom((gap - (local % gap)) % gap, length, gap).map((at) => ({
    at,
    label: clockLabel(start + at, gap),
  }));
}
