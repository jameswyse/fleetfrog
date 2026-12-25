import type { LimitWindow } from "./limits.ts";

const hour = 60;
const day = 24 * hour;
const week = 7 * day;

const longUnit = (unit: "minute" | "hour" | "day") =>
  new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "long" });

const lengths = [
  { minutes: day, format: longUnit("day") },
  { minutes: hour, format: longUnit("hour") },
  { minutes: 1, format: longUnit("minute") },
] as const;

function describeLength(minutes: number) {
  if (minutes === week) {
    return "Week";
  }

  const unit = lengths.find((length) => minutes % length.minutes === 0);

  return unit ? unit.format.format(minutes / unit.minutes) : null;
}

export function limitWindowName({ minutes, name }: Pick<LimitWindow, "minutes" | "name">) {
  const length = minutes === null ? null : describeLength(minutes);

  return [length, name].filter((part) => part !== null).join(", ") || "Limit";
}
