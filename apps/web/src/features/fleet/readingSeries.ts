import { DateTime, Duration, Schema } from "effect";

import { readingRanges } from "@fleetfrog/protocol/domain/machineReading";

import type { MachineReading } from "@fleetfrog/protocol/domain/machineReading";

import type { MachineHistory } from "./machineHistory.ts";

export const readingMetrics = ["cpu", "memory", "disk"] as const;
export type ReadingMetric = (typeof readingMetrics)[number];

export const chartedMetrics = ["cpu", "memory", "network", "temperature"] as const;
export const ChartedMetric = Schema.Literals(chartedMetrics);
export type ChartedMetric = typeof ChartedMetric.Type;

export interface ReadingPoint {
  readonly at: DateTime.Utc;
  readonly position: number;
  readonly values: ReadonlyArray<number>;
}

const known = (value: number | null) => (value === null ? [] : [value]);

export function valuesOf(
  reading: Omit<MachineReading, "at">,
  metric: ChartedMetric,
): ReadonlyArray<number> {
  switch (metric) {
    case "cpu":
      return known(reading.cpu);
    case "memory":
      return known(reading.memory);
    case "network":
      return reading.network === null
        ? []
        : [reading.network.receivedBytesPerSecond, reading.network.sentBytesPerSecond];
    case "temperature":
      return known(reading.cpuCelsius);

    default: {
      const _exhaustive: never = metric;

      return _exhaustive;
    }
  }
}

const longestGapInSteps = 2.5;

export function readingSeries(
  { range, until, readings }: MachineHistory,
  metric: ChartedMetric,
): ReadonlyArray<ReadingPoint> {
  const length = Duration.toMillis(readingRanges[range].length);
  const from = DateTime.toEpochMillis(until) - length;

  return readings.flatMap((reading) => {
    const values = valuesOf(reading, metric);
    const position = (DateTime.toEpochMillis(reading.at) - from) / length;

    return values.length === 0
      ? []
      : [{ at: reading.at, position: Math.min(1, Math.max(0, position)), values }];
  });
}

export function valuesByLine(points: ReadonlyArray<ReadingPoint>) {
  const lines = points[0]?.values ?? [];

  return lines.map((_, line) => points.flatMap(({ values }) => values[line] ?? []));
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
