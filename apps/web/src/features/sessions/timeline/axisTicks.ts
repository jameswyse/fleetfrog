import { DateTime } from "effect";

import { formatDuration } from "#/ui/formatDuration.ts";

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

export function elapsedTicks(length: number): ReadonlyArray<AxisTick> {
  return ticksFrom(0, length, gapFor(length, 4)).map((at) => ({
    at,
    label: at === 0 ? "0" : formatDuration(at),
  }));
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
