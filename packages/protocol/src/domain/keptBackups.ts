import { Array, DateTime } from "effect";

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

export function backupsOnceFull(every: BackupFrequency, retention: BackupRetention) {
  const hours = hoursBetweenBackups[every];
  const hoursBetweenDays = Math.max(24, hours);
  const { keep, keepDaily, keepWeekly, keepMonthly, keepYearly } = retention;

  const daysCovered = Math.max(
    (keepDaily * hoursBetweenDays) / 24,
    keepWeekly * 7,
    keepMonthly * 31,
    keepYearly * 366,
  );

  const hoursAgo = new Set([
    ...Array.makeBy(keep, (index) => index * hours),
    ...Array.makeBy(
      Math.ceil((daysCovered * 24) / hoursBetweenDays),
      (index) => index * hoursBetweenDays,
    ),
  ]);

  const newestFirst = Array.fromIterable(hoursAgo)
    .toSorted((one, other) => one - other)
    .map((ago) => ({ ago, startedAt: DateTime.subtract(lastDayOfAYear, { hours: ago }) }));

  const kept = Array.fromIterable(keptBackups(newestFirst, retention));

  return { count: kept.length, days: Math.round(Math.max(...kept.map(({ ago }) => ago)) / 24) };
}
