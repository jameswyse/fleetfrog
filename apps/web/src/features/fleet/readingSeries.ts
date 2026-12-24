import { DateTime, Duration, Schema } from "effect";

import { readingRanges } from "@fleetfrog/protocol/domain/machineReading";

import type { MachineHistory } from "./machineHistory.ts";

export const readingMetrics = ["cpu", "memory", "disk"] as const;
export type ReadingMetric = (typeof readingMetrics)[number];

export const chartedMetrics = ["cpu", "memory"] as const satisfies ReadonlyArray<ReadingMetric>;
export const ChartedMetric = Schema.Literals(chartedMetrics);
export type ChartedMetric = typeof ChartedMetric.Type;

export interface ReadingPoint {
  readonly at: DateTime.Utc;
  readonly position: number;
  readonly share: number;
}

const longestGapInSteps = 2.5;

export function readingSeries(
  { range, until, readings }: MachineHistory,
  metric: ChartedMetric,
): ReadonlyArray<ReadingPoint> {
  const length = Duration.toMillis(readingRanges[range].length);
  const from = DateTime.toEpochMillis(until) - length;

  return readings.flatMap((reading) => {
    const share = reading[metric];
    const position = (DateTime.toEpochMillis(reading.at) - from) / length;

    return share === null
      ? []
      : [{ at: reading.at, position: Math.min(1, Math.max(0, position)), share }];
  });
}

function stepsIn(range: MachineHistory["range"]) {
  const { length, step } = readingRanges[range];

  return Duration.toMillis(length) / Duration.toMillis(step);
}

export function unbrokenRuns(
  points: ReadonlyArray<ReadingPoint>,
  range: MachineHistory["range"],
): ReadonlyArray<ReadonlyArray<ReadingPoint>> {
  const longestGap = longestGapInSteps / stepsIn(range);
  const runs: Array<Array<ReadingPoint>> = [];

  for (const point of points) {
    const run = runs.at(-1);
    const previous = run?.at(-1);

    if (run && previous && point.position - previous.position <= longestGap) {
      run.push(point);
    } else {
      runs.push([point]);
    }
  }

  return runs;
}

export function pointNear(
  points: ReadonlyArray<ReadingPoint>,
  position: number,
  range: MachineHistory["range"],
): ReadingPoint | null {
  const distance = (point: ReadingPoint) => Math.abs(point.position - position);

  const nearest = points.reduce<ReadingPoint | null>(
    (best, point) => (best === null || distance(point) < distance(best) ? point : best),
    null,
  );

  return nearest !== null && distance(nearest) <= longestGapInSteps / 2 / stepsIn(range)
    ? nearest
    : null;
}
