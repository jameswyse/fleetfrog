import { DateTime, Duration } from "effect";

import { diskUsedBytes } from "@fleetfrog/protocol/domain/disk";

import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { DiskReadings } from "@fleetfrog/protocol/domain/machineReading";

export interface DiskTrend {
  readonly days: number;
  readonly addedBytes: number;
  readonly daysUntilFull: number | null;
}

const fewestDaysToForecast = 4;
const furthestForecastDays = 90;
const steadyHalf = 0.25;
const noticeableShare = 0.001;
const dayLength = Duration.toMillis(Duration.days(1));

const average = (values: ReadonlyArray<number>) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function dailyAverages(readings: DiskReadings["readings"], latest: number) {
  const daysBefore = ({ at }: { readonly at: DateTime.Utc }) =>
    (latest - DateTime.toEpochMillis(at)) / dayLength;

  return [...Map.groupBy(readings, (reading) => Math.floor(daysBefore(reading))).values()].map(
    (day) => ({
      daysAgo: average(day.map(daysBefore)),
      usedBytes: average(day.map(({ usedBytes }) => usedBytes)),
    }),
  );
}

function daysUntilFull(disk: Disk, readings: DiskReadings["readings"], latest: number) {
  const days = dailyAverages(readings, latest);
  const [first] = days;
  const last = days.at(-1);
  const middle = days[Math.floor(days.length / 2)];

  if (!first || !last || !middle || days.length < fewestDaysToForecast) {
    return null;
  }

  const growth = last.usedBytes - first.usedBytes;

  const slowerHalf = Math.min(
    middle.usedBytes - first.usedBytes,
    last.usedBytes - middle.usedBytes,
  );

  if (growth <= 0 || slowerHalf < growth * steadyHalf) {
    return null;
  }

  const perDay = growth / (first.daysAgo - last.daysAgo);
  const remaining = Math.max(0, disk.totalBytes - diskUsedBytes(disk)) / perDay;

  return remaining <= furthestForecastDays ? remaining : null;
}

export function diskTrend(disk: Disk, history: ReadonlyArray<DiskReadings>): DiskTrend | null {
  const readings = history.find(({ name }) => name === disk.name)?.readings ?? [];
  const [first] = readings;
  const last = readings.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  const latest = DateTime.toEpochMillis(last.at);
  const days = Math.round((latest - DateTime.toEpochMillis(first.at)) / dayLength);
  const addedBytes = last.usedBytes - first.usedBytes;

  return days === 0
    ? null
    : {
        days,
        addedBytes: Math.abs(addedBytes) < disk.totalBytes * noticeableShare ? 0 : addedBytes,
        daysUntilFull: daysUntilFull(disk, readings, latest),
      };
}
