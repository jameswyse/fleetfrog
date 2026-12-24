import { DateTime } from "effect";

import type { BackupSchedule } from "@fleetfrog/protocol/domain/backup";

import type { BackupRun } from "./backupStore.ts";

const attemptsEach = 3;
const hoursBetweenAttempts = 1;

const scheduledOn = ({ hour, timeZone }: BackupSchedule, moment: DateTime.Utc, daysLater: number) =>
  DateTime.makeZonedUnsafe(moment, { timeZone }).pipe(
    DateTime.add({ days: daysLater }),
    DateTime.setParts({ hour, minute: 0, second: 0, millisecond: 0 }),
    DateTime.toUtc,
  );

export function nextBackup(
  schedule: BackupSchedule,
  runs: ReadonlyArray<BackupRun>,
  now: DateTime.Utc,
): DateTime.Utc {
  const today = scheduledOn(schedule, now, 0);
  const isPast = DateTime.isLessThanOrEqualTo(today, now);
  const latest = isPast ? today : scheduledOn(schedule, now, -1);
  const upcoming = isPast ? scheduledOn(schedule, now, 1) : today;

  const since = runs.filter(({ startedAt }) => DateTime.isGreaterThanOrEqualTo(startedAt, latest));
  const [newest] = since;

  if (newest === undefined) {
    return latest;
  }

  if (since.some(({ bytes }) => bytes !== null) || since.length >= attemptsEach) {
    return upcoming;
  }

  return DateTime.min(
    DateTime.add(newest.endedAt ?? newest.startedAt, { hours: hoursBetweenAttempts }),
    upcoming,
  );
}
