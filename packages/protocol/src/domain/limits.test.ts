import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { paceWhenRead } from "./limits.ts";

import type { LimitWindow } from "./limits.ts";

const hourMillis = 3_600_000;

function paceAfter(hoursPassed: number, usedPercent: number, window: Partial<LimitWindow> = {}) {
  const pace = paceWhenRead(
    {
      minutes: 600,
      name: null,
      usedPercent,
      resetsAt: DateTime.makeUnsafe(10 * hourMillis),
      ...window,
    },
    DateTime.makeUnsafe(hoursPassed * hourMillis),
    hoursPassed * hourMillis,
  );

  return (
    pace && {
      passed: pace.passed,
      runsOutAfterHours: pace.runsOutAt && DateTime.toEpochMillis(pace.runsOutAt) / hourMillis,
    }
  );
}

test("a limit is predicted to run out only when more of it is used than time has passed", () => {
  assert.deepEqual(paceAfter(4, 80), { passed: 0.4, runsOutAfterHours: 5 });
  assert.deepEqual(paceAfter(4, 40.4), { passed: 0.4, runsOutAfterHours: null });
  assert.deepEqual(paceAfter(4, 10), { passed: 0.4, runsOutAfterHours: null });
});

test("nothing is predicted in the first tenth of a period", () => {
  assert.deepEqual(paceAfter(0.5, 20), { passed: 0.05, runsOutAfterHours: null });
  assert.deepEqual(paceAfter(1, 20), { passed: 0.1, runsOutAfterHours: 5 });
});

test("a limit has no pace when it is used up or its place in the period is unknown", () => {
  assert.equal(paceAfter(4, 100), null);
  assert.equal(paceAfter(4, 99.5), null);
  assert.equal(paceAfter(4, 50, { minutes: null }), null);
  assert.equal(paceAfter(4, 50, { minutes: 0 }), null);
  assert.equal(paceAfter(4, 50, { resetsAt: null }), null);
  assert.equal(paceAfter(-0.1, 50), null);
  assert.equal(paceAfter(10, 50), null);
});
