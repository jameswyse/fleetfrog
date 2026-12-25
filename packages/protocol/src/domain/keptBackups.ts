import { Array, DateTime, Struct } from "effect";

import { hoursBetweenBackups, type BackupFrequency, type BackupRetention } from "./backup.ts";

const periodStarts = {
  keepDaily: DateTime.startOf("day"),
  keepWeekly: DateTime.startOf("week", { weekStartsOn: 1 }),
  keepMonthly: DateTime.startOf("month"),
  keepYearly: DateTime.startOf("year"),
};

export function keptBackups<Backup extends { readonly startedAt: DateTime.DateTime }>(
  newestFirst: ReadonlyArray<Backup>,
  { keep, ...periods }: BackupRetention,
): ReadonlySet<Backup> {
  const newestOfEach = (period: keyof typeof periodStarts) => {
    const found = new Map<number, Backup>();

    for (const backup of newestFirst) {
      if (found.size === periods[period]) {
        break;
      }

      const start = periodStarts[period](backup.startedAt).epochMilliseconds;

      if (!found.has(start)) {
        found.set(start, backup);
      }
    }

    return [...found.values()];
  };

  return new Set([
    ...newestFirst.slice(0, keep),
    ...newestOfEach("keepDaily"),
    ...newestOfEach("keepWeekly"),
    ...newestOfEach("keepMonthly"),
    ...newestOfEach("keepYearly"),
  ]);
}

const lastDayOfAYear = DateTime.makeUnsafe("2026-12-31T23:00:00Z");
const millisecondsInAnHour = 3_600_000;

export function backupsOnceFull(every: BackupFrequency, { keep, ...periods }: BackupRetention) {
  const hoursApart = hoursBetweenBackups[every];
  const hoursAgo = new Set(Array.makeBy(keep, (index) => index * hoursApart));

  for (const period of Struct.keys(periodStarts)) {
    let hours = 0;

    for (let found = 0; found < periods[period]; found += 1) {
      hoursAgo.add(hours);
      const start = periodStarts[period](DateTime.subtract(lastDayOfAYear, { hours }));
      const sinceStart = lastDayOfAYear.epochMilliseconds - start.epochMilliseconds;
      hours = (Math.floor(sinceStart / millisecondsInAnHour / hoursApart) + 1) * hoursApart;
    }
  }

  return { count: hoursAgo.size, hours: Math.max(...hoursAgo) };
}
