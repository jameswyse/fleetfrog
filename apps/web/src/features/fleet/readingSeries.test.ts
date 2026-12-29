import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { pointNear, readingSeries, unbrokenRuns } from "./readingSeries.ts";

import type { MachineHistory } from "./machineHistory.ts";

const reading = (time: string, cpu: number | null) => ({
  at: DateTime.makeUnsafe(`2026-09-01T${time}:00Z`),
  cpu,
  memory: null,
  gpu: null,
  network: null,
  cpuCelsius: null,
});

const history: MachineHistory = {
  range: "hour",
  until: DateTime.makeUnsafe("2026-09-01T10:00:00Z"),
  readings: [
    reading("09:00", 0.1),
    reading("09:01", null),
    reading("09:02", 0.2),
    reading("09:30", 0.3),
    reading("10:00", 0.4),
  ],
};

const points = readingSeries(history, "cpu");

test("readings sit where they fall in the range, without the ones that had no value", () => {
  assert.deepEqual(
    points.map(({ position, values }) => [Number(position.toFixed(3)), ...values]),
    [
      [0, 0.1],
      [0.033, 0.2],
      [0.5, 0.3],
      [1, 0.4],
    ],
  );
});

test("one missed reading joins up, while time offline leaves a gap in the line", () => {
  assert.deepEqual(
    unbrokenRuns(points, "hour").map((run) => run.flatMap(({ values }) => values)),
    [[0.1, 0.2], [0.3], [0.4]],
  );
});

test("pointing at a gap finds no reading", () => {
  assert.deepEqual(pointNear(points, 0.51, "hour")?.values, [0.3]);
  assert.equal(pointNear(points, 0.25, "hour"), null);
});
