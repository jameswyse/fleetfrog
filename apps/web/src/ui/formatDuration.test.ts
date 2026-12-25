import { assert, describe, test } from "ubqtest";

import { formatDuration, formatMinutes, formatShortDuration } from "./formatDuration.ts";

const unit = (name: string, value: number) =>
  new Intl.NumberFormat(undefined, { style: "unit", unit: name, unitDisplay: "short" }).format(
    value,
  );

describe("formatDuration", () => {
  test("shows the largest unit and the next one down, leaving out an empty remainder", () => {
    assert.equal(formatDuration(400), `<${unit("second", 1)}`);
    assert.equal(formatDuration(59_000), unit("second", 59));
    assert.equal(formatDuration(252_000), `${unit("minute", 4)} ${unit("second", 12)}`);
    assert.equal(formatDuration(3_600_000), unit("hour", 1));
    assert.equal(
      formatDuration((86_400 + 3 * 3600 + 59) * 1000),
      `${unit("day", 1)} ${unit("hour", 3)}`,
    );
  });
});

describe("formatMinutes", () => {
  test("leaves out the seconds once there is a whole minute", () => {
    assert.equal(formatMinutes(21_000), unit("second", 21));
    assert.equal(formatMinutes(729_000), unit("minute", 12));
  });
});

describe("formatShortDuration", () => {
  test("tells apart steps that take less than ten seconds", () => {
    assert.equal(formatShortDuration(40), `<${unit("second", 0.1)}`);
    assert.equal(formatShortDuration(2340), unit("second", 2.3));
    assert.equal(formatShortDuration(10_000), unit("second", 10));
    assert.equal(formatShortDuration(252_000), `${unit("minute", 4)} ${unit("second", 12)}`);
  });
});
