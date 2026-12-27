import { DateTime } from "effect";

import { readTime } from "../sessionSummary.ts";

export function eventTime(recorded: string | null) {
  const time = readTime(recorded);

  return time === null ? null : Date.parse(time);
}

export function timestamp(at: number) {
  return DateTime.formatIso(DateTime.makeUnsafe(at));
}

export function formatTime(at: number | null) {
  return at === null ? null : timestamp(at);
}

export function delayed(at: number | null, by: number) {
  return at === null ? null : at + by;
}

export function later(left: number | null, right: number | null) {
  return left === null || right === null ? (left ?? right) : Math.max(left, right);
}

export function runsBackwards({ start, end }: Record<"start" | "end", number | null>) {
  return start !== null && end !== null && end < start;
}

export function offsetFrom(origin: number | null, at: number | null) {
  return origin === null || at === null || at < origin ? null : at - origin;
}
