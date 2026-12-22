import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

import { calendarDay, CalendarDay, wholeDays } from "./calendarDay.ts";

const brisbane = DateTime.zoneMakeNamedUnsafe("Australia/Brisbane");

test("a range starts at local midnight", () => {
  assert.deepEqual(wholeDays({ from: "2026-09-10" }, brisbane), {
    from: "2026-09-09T14:00:00.000Z",
  });
});

test("the last day of a range is included when clocks change that day", () => {
  const newYork = DateTime.zoneMakeNamedUnsafe("America/New_York");

  assert.deepEqual(wholeDays({ from: "2026-10-31", to: "2026-11-01" }, newYork), {
    from: "2026-10-31T04:00:00.000Z",
    to: "2026-11-02T05:00:00.000Z",
  });
});

test("a time before midnight UTC belongs to the local day", () => {
  const at = DateTime.makeUnsafe("2026-09-09T20:00:00.000Z");
  assert.equal(calendarDay(at, brisbane), "2026-09-10");
});

test("a day that doesn't exist is refused", () => {
  const valid = Schema.is(CalendarDay);
  assert.equal(valid("2026-02-28"), true);
  assert.equal(valid("2026-02-30"), false);
});
