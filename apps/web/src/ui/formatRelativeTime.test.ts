import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { formatAge, speakAge } from "./formatRelativeTime.ts";

describe("formatAge", () => {
  test("shows how long ago something happened in its largest whole unit", () => {
    const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-26T12:00:00Z"));
    const ago = (seconds: number) => DateTime.makeUnsafe(now - seconds * 1000);

    assert.deepEqual(
      [0, 59, 60, 3599, 3600, 86_399, 86_400, 5 * 86_400].map((seconds) =>
        formatAge(ago(seconds), now),
      ),
      ["now", "now", "1m", "59m", "1h", "23h", "1d", "5d"],
    );
    assert.equal(formatAge(ago(-30), now), "now");
  });

  test("reads the same age aloud as it shows", () => {
    const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-26T12:00:00Z"));
    const ago = (seconds: number) => DateTime.makeUnsafe(now - seconds * 1000);
    const spoken = new Intl.RelativeTimeFormat(undefined, { numeric: "always" });

    assert.deepEqual(
      [90 * 60, 36 * 3600].map((seconds) => formatAge(ago(seconds), now)),
      ["1h", "1d"],
    );
    assert.deepEqual(
      [90 * 60, 36 * 3600].map((seconds) => speakAge(ago(seconds), now)),
      [spoken.format(-1, "hour"), spoken.format(-1, "day")],
    );
  });
});
