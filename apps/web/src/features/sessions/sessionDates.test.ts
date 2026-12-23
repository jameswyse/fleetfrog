import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { startedBetween } from "./sessionDates.ts";

const brisbane = { today: "2026-09-10", zone: DateTime.zoneMakeNamedUnsafe("Australia/Brisbane") };

test("a period includes today", () => {
  assert.deepEqual(startedBetween({ period: "today" }, brisbane), {
    from: "2026-09-09T14:00:00.000Z",
  });

  assert.deepEqual(startedBetween({ period: "week" }, brisbane), {
    from: "2026-09-03T14:00:00.000Z",
  });
});
