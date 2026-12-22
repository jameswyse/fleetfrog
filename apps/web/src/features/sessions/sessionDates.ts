import { DateTime, Option, Schema } from "effect";

export const StartDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((date) =>
    Option.exists(DateTime.make(date), (at) => DateTime.formatIsoDateUtc(at) === date),
  ),
);

export const SessionPeriod = Schema.Literals(["today", "week", "month"]);
export type SessionPeriod = typeof SessionPeriod.Type;

const daysBack = { today: 0, week: 6, month: 29 } satisfies Record<SessionPeriod, number>;

function shift(date: string, days: number) {
  return DateTime.makeUnsafe(date).pipe(DateTime.add({ days }), DateTime.formatIsoDateUtc);
}

function startOf(date: string, zone: DateTime.TimeZone) {
  return DateTime.makeZonedUnsafe(`${date}T00:00:00`, {
    timeZone: zone,
    adjustForTimeZone: true,
  }).pipe(DateTime.toUtc, DateTime.formatIso);
}

export function localDate(at: DateTime.DateTime, zone: DateTime.TimeZone) {
  return DateTime.formatIsoDate(DateTime.setZone(at, zone));
}

export function startedBetween(
  filter: {
    readonly period?: SessionPeriod | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
  },
  { today, zone }: { readonly today: string; readonly zone: DateTime.TimeZone },
) {
  const { period, to } = filter;
  const from = period === undefined ? filter.from : shift(today, -daysBack[period]);

  return {
    ...(from !== undefined && { from: startOf(from, zone) }),
    ...(period === undefined && to !== undefined && { to: startOf(shift(to, 1), zone) }),
  };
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

  if (date === shift(today, -1)) {
    return "Yesterday";
  }

  return (date.slice(0, 4) === today.slice(0, 4) ? sameYear : otherYear).format(Date.parse(date));
}

export function formatDate(date: string) {
  return chosen.format(Date.parse(date));
}
