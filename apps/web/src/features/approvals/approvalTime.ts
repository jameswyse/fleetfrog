import { DateTime } from "effect";

import { dateAndTime, timeOfDay } from "#/ui/dateFormats.ts";

const day = 86_400_000;
const nearbyDay = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);

export function dayAndTime(at: DateTime.Utc, now: number) {
  const date = DateTime.toDate(at);
  const days = Math.round((startOfDay(date.getTime()) - startOfDay(now)) / day);

  return Math.abs(days) > 1
    ? `on ${dateAndTime.format(date)}`
    : `${nearbyDay.format(days, "day")} at ${timeOfDay.format(date)}`;
}
