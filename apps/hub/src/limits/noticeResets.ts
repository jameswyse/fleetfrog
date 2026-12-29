import { DateTime, Duration, Struct } from "effect";

import { LimitsReading } from "@fleetfrog/protocol/domain/limits";

import type { LimitWindow } from "@fleetfrog/protocol/domain/limits";

export const ComparedReading = LimitsReading.mapFields(
  Struct.pick(["plan", "windows", "resets", "readAt"]),
);
export type ComparedReading = typeof ComparedReading.Type;

const week = Duration.toMinutes(Duration.weeks(1));
const timeWobble = Duration.minutes(5);
const smallestDrop = 5;
const largestShareLeft = 1 / 3;

const isWellAfter = (later: DateTime.Utc, earlier: DateTime.Utc) =>
  DateTime.isGreaterThan(later, DateTime.addDuration(earlier, timeWobble));

function onlyMatch(windows: readonly LimitWindow[], { name, minutes }: LimitWindow) {
  const matches = windows.filter((window) => window.name === name && window.minutes === minutes);

  return matches.length === 1 ? matches[0] : undefined;
}

function periodStart({ minutes, resetsAt }: LimitWindow) {
  return minutes === null || resetsAt === null ? null : DateTime.subtract(resetsAt, { minutes });
}

function hasSpentSavedReset(before: ComparedReading, after: ComparedReading) {
  const count = (resets: NonNullable<ComparedReading["resets"]>) =>
    resets.reduce((total, reset) => total + reset.count, 0);

  const unexpired = (before.resets ?? []).filter(
    ({ expiresAt }) => expiresAt !== null && isWellAfter(expiresAt, after.readAt),
  );

  return after.resets !== undefined && count(after.resets) < count(unexpired);
}

interface WindowReading {
  readonly window: LimitWindow;
  readonly readAt: DateTime.Utc;
}

function noticeReset(before: WindowReading, after: WindowReading) {
  const { usedPercent, resetsAt: dueAt } = before.window;
  const { usedPercent: usedSince, resetsAt: nextDueAt } = after.window;
  const drop = usedPercent - usedSince;

  if (usedPercent === 0) {
    return null;
  }

  const dropped = drop >= smallestDrop && usedSince < usedPercent * largestShareLeft;

  if (dueAt === null) {
    return dropped ? "unknown" : null;
  }

  const wasDue = DateTime.isGreaterThanOrEqualTo(after.readAt, dueAt);
  const lapsed = nextDueAt === null && wasDue && drop > 0;

  const lastStart = periodStart(before.window);
  const wasRunning = lastStart !== null && isWellAfter(before.readAt, lastStart);
  const nextStart = periodStart(after.window);

  const lastPeriodUntil = DateTime.min(before.readAt, DateTime.subtractDuration(dueAt, timeWobble));

  const startedSince =
    nextDueAt !== null &&
    isWellAfter(nextDueAt, dueAt) &&
    (wasDue || wasRunning) &&
    (nextStart === null ? wasDue : DateTime.isGreaterThan(nextStart, lastPeriodUntil));

  if (!startedSince && !lapsed && !dropped) {
    return null;
  }

  const wasEarly =
    isWellAfter(dueAt, after.readAt) ||
    (startedSince && nextStart !== null && isWellAfter(dueAt, nextStart));

  return wasEarly ? "early" : "scheduled";
}

export function noticeResets(before: ComparedReading, after: ComparedReading) {
  if (before.plan !== after.plan) {
    return [];
  }

  const spentSaved = hasSpentSavedReset(before, after);

  return before.windows.flatMap((window) => {
    const next = onlyMatch(after.windows, window);

    const timing =
      next &&
      onlyMatch(before.windows, window) &&
      noticeReset({ window, readAt: before.readAt }, { window: next, readAt: after.readAt });

    const isLong = window.minutes === null || window.minutes >= week;

    if (!timing || !(isLong || timing === "early")) {
      return [];
    }

    return [
      {
        plan: before.plan,
        ...Struct.pick(window, ["name", "minutes", "usedPercent"]),
        kind: spentSaved && timing !== "scheduled" ? "saved" : timing,
        dueAt: window.resetsAt,
        lastReadAt: before.readAt,
        noticedAt: after.readAt,
      } as const,
    ];
  });
}
