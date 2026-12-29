import { DateTime, Duration, Struct } from "effect";

import { LimitsReading } from "@fleetfrog/protocol/domain/limits";

import type { LimitWindow } from "@fleetfrog/protocol/domain/limits";

export const ComparedReading = LimitsReading.mapFields(
  Struct.pick(["plan", "windows", "resets", "readAt"]),
);
export type ComparedReading = typeof ComparedReading.Type;

const week = Duration.toMinutes(Duration.weeks(1));
const timeWobble = Duration.minutes(5);
const lateReadingsArriveWithin = Duration.hours(2);
const smallestDrop = 5;
const largestShareLeft = 1 / 3;

const isWellAfter = (later: DateTime.Utc, earlier: DateTime.Utc) =>
  DateTime.isGreaterThan(later, DateTime.addDuration(earlier, timeWobble));

function onlyMatch(windows: readonly LimitWindow[], { name, minutes }: LimitWindow) {
  const matches = windows.filter((window) => window.name === name && window.minutes === minutes);

  return matches.length === 1 ? matches[0] : undefined;
}

export function isOutOfOrder(before: ComparedReading, after: ComparedReading) {
  if (!DateTime.isGreaterThan(after.readAt, before.readAt)) {
    return true;
  }

  const resetTimes = before.windows.flatMap((window) => {
    const known = window.resetsAt;
    const next = onlyMatch(after.windows, window)?.resetsAt;

    return known && next ? [{ known, next }] : [];
  });

  return (
    before.plan === after.plan &&
    DateTime.isLessThan(
      after.readAt,
      DateTime.addDuration(before.readAt, lateReadingsArriveWithin),
    ) &&
    resetTimes.some(({ known, next }) => isWellAfter(known, next)) &&
    !resetTimes.some(({ known, next }) => isWellAfter(next, known))
  );
}

function periodStart({ minutes, resetsAt }: LimitWindow) {
  return minutes === null || resetsAt === null ? null : DateTime.subtract(resetsAt, { minutes });
}

function hasSpentSavedReset(before: ComparedReading, after: ComparedReading) {
  const count = (resets: ComparedReading["resets"] = []) =>
    resets.reduce((total, reset) => total + reset.count, 0);

  const unexpired = before.resets?.filter(
    ({ expiresAt }) => expiresAt !== null && isWellAfter(expiresAt, after.readAt),
  );

  return count(after.resets) < count(unexpired);
}

function noticeReset(
  { window, readAt: lastReadAt }: { readonly window: LimitWindow; readonly readAt: DateTime.Utc },
  { window: next, readAt }: { readonly window: LimitWindow; readonly readAt: DateTime.Utc },
) {
  const dueAt = window.resetsAt;

  if (dueAt === null || window.usedPercent === 0) {
    return null;
  }

  const drop = window.usedPercent - next.usedPercent;
  const wasDue = DateTime.isGreaterThanOrEqualTo(readAt, dueAt);
  const startedAt = periodStart(next);
  const lastPeriodUntil = DateTime.min(lastReadAt, DateTime.subtractDuration(dueAt, timeWobble));

  const startedSince =
    next.resetsAt !== null &&
    isWellAfter(next.resetsAt, dueAt) &&
    (startedAt === null ? wasDue : DateTime.isGreaterThan(startedAt, lastPeriodUntil)) &&
    (wasDue || drop > 0);

  const lapsed = next.resetsAt === null && wasDue && drop > 0;

  const dropped = drop >= smallestDrop && next.usedPercent < window.usedPercent * largestShareLeft;

  if (!startedSince && !lapsed && !dropped) {
    return null;
  }

  const early =
    isWellAfter(dueAt, readAt) ||
    (startedSince && startedAt !== null && isWellAfter(dueAt, startedAt));

  return { dueAt, early };
}

export function noticeResets(before: ComparedReading, after: ComparedReading) {
  if (before.plan !== after.plan) {
    return [];
  }

  const spentSaved = hasSpentSavedReset(before, after);

  return before.windows.flatMap((window) => {
    const next = onlyMatch(after.windows, window);

    const reset =
      onlyMatch(before.windows, window) &&
      next &&
      noticeReset({ window, readAt: before.readAt }, { window: next, readAt: after.readAt });

    if (!reset || !(reset.early || window.minutes === null || window.minutes >= week)) {
      return [];
    }

    return [
      {
        plan: before.plan,
        ...Struct.pick(window, ["name", "minutes", "usedPercent"]),
        kind: reset.early ? (spentSaved ? "saved" : "early") : "scheduled",
        dueAt: reset.dueAt,
        lastReadAt: before.readAt,
        noticedAt: after.readAt,
      } as const,
    ];
  });
}
