import { Schema } from "effect";

import { addDays, wholeDays } from "@fleetfrog/protocol/domain/calendarDay";

import type { DateTime } from "effect";

export const SessionPeriod = Schema.Literals(["today", "week", "month"]);
export type SessionPeriod = typeof SessionPeriod.Type;

const daysBack = { today: 0, week: 6, month: 29 } satisfies Record<SessionPeriod, number>;

export function chosenDays(
  filter: {
    readonly period?: SessionPeriod | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
  },
  { today, zone }: { readonly today: string; readonly zone: DateTime.TimeZone },
) {
  const { period } = filter;

  return wholeDays(
    period === undefined ? filter : { from: addDays(today, -daysBack[period]) },
    zone,
  );
}

const sameYear = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
});

const otherYear = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});

const chosen = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });

export function dayName(date: string, today: string) {
  if (date === today) {
    return "Today";
  }

  if (date === addDays(today, -1)) {
    return "Yesterday";
  }

  return (date.slice(0, 4) === today.slice(0, 4) ? sameYear : otherYear).format(Date.parse(date));
}

const short = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

export function shortDate(date: string) {
  return short.format(Date.parse(date));
}

export function formatDate(date: string) {
  return chosen.format(Date.parse(date));
}

export function formatDates(from: string, to: string) {
  return chosen.formatRange(Date.parse(from), Date.parse(to));
}
