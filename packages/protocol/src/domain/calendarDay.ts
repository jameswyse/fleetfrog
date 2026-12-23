import { DateTime, Option, Schema } from "effect";

const expectedDay = { expected: "a day such as 2026-06-30" };

export const CalendarDay = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u, expectedDay),
  Schema.makeFilter(
    (day) => Option.exists(DateTime.make(day), (at) => DateTime.formatIsoDateUtc(at) === day),
    expectedDay,
  ),
);

export function calendarDay(at: DateTime.DateTime, zone: DateTime.TimeZone) {
  return DateTime.formatIsoDate(DateTime.setZone(at, zone));
}

export function addDays(day: string, days: number) {
  return DateTime.makeUnsafe(day).pipe(DateTime.add({ days }), DateTime.formatIsoDateUtc);
}

function startOfDay(day: string, zone: DateTime.TimeZone) {
  return DateTime.makeZonedUnsafe(`${day}T00:00:00`, {
    timeZone: zone,
    adjustForTimeZone: true,
  }).pipe(DateTime.toUtc, DateTime.formatIso);
}

export function wholeDays(
  { from, to }: { readonly from?: string | undefined; readonly to?: string | undefined },
  zone: DateTime.TimeZone,
) {
  return {
    ...(from !== undefined && { from: startOfDay(from, zone) }),
    ...(to !== undefined && { to: startOfDay(addDays(to, 1), zone) }),
  };
}
