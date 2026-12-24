import { assert, test } from "ubqtest";

import { readingScale } from "./readingScale.ts";

test("network speed is drawn from zero to the next round speed that halves cleanly", () => {
  assert.deepEqual(readingScale("network", [48_000, 2_400_000]), { lowest: 0, highest: 4_000_000 });
  assert.deepEqual(readingScale("network", [10_000_000]), { lowest: 0, highest: 10_000_000 });
  assert.deepEqual(readingScale("network", [0, 0]), { lowest: 0, highest: 2000 });
});

test("temperature is drawn around its readings, never magnifying a change of a few degrees", () => {
  assert.deepEqual(readingScale("temperature", [44, 46]), { lowest: 40, highest: 60 });
  assert.deepEqual(readingScale("temperature", [39, 61]), { lowest: 30, highest: 90 });
  assert.deepEqual(readingScale("temperature", [38, 97]), { lowest: 0, highest: 100 });
});
