import { networkDirections } from "./readingLabels.ts";
import { formatCelsius, formatFahrenheit, formatSpeed, percent } from "./systemFormat.ts";

import type { ChartedMetric } from "@fleetfrog/protocol/domain/preferences";

export interface ReadingScale {
  readonly lowest: number;
  readonly highest: number;
}

const wholeScale: ReadingScale = { lowest: 0, highest: 1 };
const lowestTopSpeed = 2000;
const roundedTops = [1, 2, 4, 6, 8, 10];
const degreesBetweenLines = [10, 20, 30, 50];

function speedScale(fastest: number): ReadingScale {
  const top = Math.max(fastest, lowestTopSpeed);
  const magnitude = 10 ** Math.floor(Math.log10(top));
  const rounded = roundedTops.find((step) => step * magnitude >= top) ?? 10;

  return { lowest: 0, highest: rounded * magnitude };
}

function temperatureScale(coolest: number, hottest: number): ReadingScale {
  const scales = degreesBetweenLines.map((step) => {
    const lowest = Math.floor(coolest / step) * step;

    return { lowest, highest: lowest + 2 * step };
  });

  return scales.find(({ highest }) => highest >= hottest) ?? { lowest: coolest, highest: hottest };
}

export function readingScale(metric: ChartedMetric, values: ReadonlyArray<number>): ReadingScale {
  switch (metric) {
    case "cpu":
    case "memory":
    case "gpu":
      return wholeScale;
    case "network":
      return speedScale(Math.max(...values));
    case "temperature":
      return temperatureScale(Math.min(...values), Math.max(...values));

    default: {
      const _exhaustive: never = metric;

      return _exhaustive;
    }
  }
}

const formatReading = {
  cpu: (share) => percent.format(share),
  memory: (share) => percent.format(share),
  gpu: (share) => percent.format(share),
  network: formatSpeed,
  temperature: formatCelsius,
} satisfies Record<ChartedMetric, (value: number, unitFor?: number) => string>;

export function readingFormat(metric: ChartedMetric, { fahrenheit }: { fahrenheit: boolean }) {
  const value = metric === "temperature" && fahrenheit ? formatFahrenheit : formatReading[metric];

  function describe(values: ReadonlyArray<number>) {
    const figures = values.map((reading) => value(reading));

    return metric === "network"
      ? networkDirections.map(({ name }, line) => `${figures[line]} ${name}`).join(", ")
      : figures.join("");
  }

  return { metric, value, describe };
}

export type ReadingFormat = ReturnType<typeof readingFormat>;
