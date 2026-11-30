import { assert, describe, test } from "ubqtest";

import { formatDuration } from "./formatDuration.ts";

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
