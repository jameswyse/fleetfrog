import { Array, DateTime, Option } from "effect";

import {
  hoursBetweenBackups,
  weekdays,
  type BackupSchedule,
} from "@fleetfrog/protocol/domain/backup";

import type { BackupRun } from "./backupStore.ts";

const attemptsEach = 3;
const hoursBetweenAttempts = 1;
const daysInAWeek = 7;

function timesAround({ every, hour, timeZone }: BackupSchedule, moment: DateTime.Utc) {
  const today = DateTime.makeZonedUnsafe(moment, { timeZone });
  const weekday = weekdays.findIndex((name) => name === every);
  const hoursApart = Math.min(24, hoursBetweenBackups[every]);
  const hours = Array.range(0, 23).filter((each) => (each - hour) % hoursApart === 0);

  return Array.range(-daysInAWeek, daysInAWeek)
    .map((days) => DateTime.toParts(DateTime.add(today, { days })))
    .filter(({ weekDay }) => weekday === -1 || weekDay === (weekday + 1) % daysInAWeek)
    .flatMap(({ year, month, day }) =>
      hours.map((each) =>
        DateTime.toUtc(
          DateTime.makeZonedUnsafe(
            { year, month, day, hour: each },
            { timeZone, adjustForTimeZone: true },
          ),
        ),
      ),
    );
}

export function nextBackup(
  schedule: BackupSchedule,
  runs: ReadonlyArray<BackupRun>,
  now: DateTime.Utc,
): DateTime.Utc {
  const times = timesAround(schedule, now);
  const isFuture = DateTime.isGreaterThan(now);
  const latest = Option.getOrThrow(Array.findLast(times, (time) => !isFuture(time)));
  const upcoming = Option.getOrThrow(Array.findFirst(times, isFuture));

  const since = runs.filter(({ startedAt }) =>
    DateTime.between(startedAt, { minimum: latest, maximum: now }),
  );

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
