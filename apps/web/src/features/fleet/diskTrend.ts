import { DateTime, Duration } from "effect";

import { diskUsedBytes } from "@fleetfrog/protocol/domain/disk";

import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { DiskReadings } from "@fleetfrog/protocol/domain/machineReading";

export interface DiskTrend {
  readonly days: number;
  readonly addedBytes: number;
  readonly daysUntilFull: number | null;
}

const fewestDailyChanges = 4;
const furthestForecastDays = 90;
const noticeableShare = 0.001;
const dayLength = Duration.toMillis(Duration.days(1));

const average = (values: ReadonlyArray<number>) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function dailyChanges(readings: DiskReadings["readings"], latest: number) {
  const daysBefore = ({ at }: { readonly at: DateTime.Utc }) =>
    (latest - DateTime.toEpochMillis(at)) / dayLength;

  const days = [
    ...Map.groupBy(readings, (reading) => Math.floor(daysBefore(reading))).values(),
  ].map((day) => ({
    daysAgo: average(day.map(daysBefore)),
    usedBytes: average(day.map(({ usedBytes }) => usedBytes)),
  }));

  return days
    .slice(1)
    .map((day, index) => {
      const before = days[index] ?? day;

      return (day.usedBytes - before.usedBytes) / (before.daysAgo - day.daysAgo);
    })
    .toSorted((left, right) => left - right);
}

function daysUntilFull(disk: Disk, changes: ReadonlyArray<number>) {
  const typicalChange = changes[Math.floor((changes.length - 1) / 2)] ?? 0;
  const remaining = (disk.totalBytes - diskUsedBytes(disk)) / typicalChange;

  return changes.length >= fewestDailyChanges &&
    typicalChange > 0 &&
    remaining > 0 &&
    remaining <= furthestForecastDays
    ? remaining
    : null;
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
  const change = diskUsedBytes(disk) - first.usedBytes;
  const addedBytes = Math.abs(change) < disk.totalBytes * noticeableShare ? 0 : change;

  return days === 0
    ? null
    : {
        days,
        addedBytes,
        daysUntilFull: addedBytes > 0 ? daysUntilFull(disk, dailyChanges(readings, latest)) : null,
      };
}
