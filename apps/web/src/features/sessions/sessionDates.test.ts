import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

import { localDate, startedBetween, StartDate } from "./sessionDates.ts";

const brisbane = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };

test("a period starts at local midnight and includes today", () => {
  assert.deepEqual(startedBetween({ period: "today" }, brisbane), {
    from: "2026-09-09T14:00:00.000Z",
  });

  assert.deepEqual(startedBetween({ period: "week" }, brisbane), {
    from: "2026-09-03T14:00:00.000Z",
  });
});

test("the last day of a range is included when clocks change that day", () => {
  const newYork = { today: "2026-12-01", zone: DateTime.zoneMakeNamedUnsafe("America/New_York") };

  assert.deepEqual(startedBetween({ from: "2026-10-31", to: "2026-11-01" }, newYork), {
    from: "2026-10-31T04:00:00.000Z",
    to: "2026-11-02T05:00:00.000Z",
  });
});

test("a session started before midnight UTC belongs to the local day", () => {
  const at = DateTime.makeUnsafe("2026-09-09T20:00:00.000Z");
  assert.equal(localDate(at, brisbane.zone), "2026-09-10");
});

test("a link can't name a day that doesn't exist", () => {
  const valid = Schema.is(StartDate);
  assert.equal(valid("2026-02-28"), true);
  assert.equal(valid("2026-02-30"), false);
});
