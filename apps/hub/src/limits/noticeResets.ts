import { DateTime, Duration, Struct } from "effect";

import { LimitsReading } from "@fleetfrog/protocol/domain/limits";

import type { LimitWindow } from "@fleetfrog/protocol/domain/limits";

export const ComparedReading = LimitsReading.mapFields(
  Struct.pick(["plan", "windows", "resets", "readAt"]),
);
export type ComparedReading = typeof ComparedReading.Type;

const day = Duration.toMinutes(Duration.days(1));
export const timeWobble = Duration.minutes(5);
const smallestDrop = 5;
const largestShareLeft = 1 / 3;
const longestShareUseStaysUncleared = 1 / 24;

export const lastsADay = ({ minutes }: Pick<LimitWindow, "minutes">) =>
  minutes === null || minutes >= day;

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

function noticeReset(before: WindowReading, after: WindowReading, spentSaved: boolean) {
  const { minutes, usedPercent, resetsAt: dueAt } = before.window;
  const { usedPercent: usedSince, resetsAt: nextDueAt } = after.window;
  const drop = usedPercent - usedSince;

  if (usedPercent === 0) {
    return null;
  }

  const dropped = drop >= smallestDrop && usedSince < usedPercent * largestShareLeft;

  if (dueAt === null) {
    return dropped ? ({ kind: "unknown", dueAt } as const) : null;
  }

  const wasDue = DateTime.isGreaterThanOrEqualTo(after.readAt, dueAt);
  const lapsed = nextDueAt === null && wasDue && drop > 0;

  const lastStart = periodStart(before.window);
  const wasRunning = lastStart !== null && isWellAfter(before.readAt, lastStart);
  const nextStart = periodStart(after.window);

  const startedSince =
    nextDueAt !== null &&
    isWellAfter(nextDueAt, dueAt) &&
    (wasDue || wasRunning) &&
    (nextStart === null ? wasDue : DateTime.isGreaterThan(nextStart, before.readAt));

  if (!startedSince && !lapsed && !dropped) {
    return null;
  }

  const wasEarly =
    isWellAfter(dueAt, after.readAt) ||
    (startedSince && nextStart !== null && isWellAfter(dueAt, nextStart));

  if (!wasEarly) {
    return { kind: "scheduled", dueAt } as const;
  }

  const clearedUseOfLastPeriod =
    !startedSince &&
    !spentSaved &&
    lastStart !== null &&
    minutes !== null &&
    DateTime.isLessThanOrEqualTo(
      before.readAt,
      DateTime.add(lastStart, { minutes: minutes * longestShareUseStaysUncleared }),
    );

  return clearedUseOfLastPeriod
    ? ({ kind: "scheduled", dueAt: lastStart } as const)
    : ({ kind: "early", dueAt } as const);
}

export function noticeResets(before: ComparedReading, after: ComparedReading) {
  if (before.plan !== after.plan) {
    return [];
  }

  const spentSaved = hasSpentSavedReset(before, after);

  return before.windows.flatMap((window) => {
    const next = onlyMatch(after.windows, window);

    const reset =
      next &&
      onlyMatch(before.windows, window) &&
      noticeReset(
        { window, readAt: before.readAt },
        { window: next, readAt: after.readAt },
        spentSaved,
      );

    if (!reset || !(lastsADay(window) || reset.kind === "early")) {
      return [];
    }

    return [
      {
        plan: before.plan,
        ...Struct.pick(window, ["name", "minutes", "usedPercent"]),
        kind: spentSaved && reset.kind !== "scheduled" ? "saved" : reset.kind,
        dueAt: reset.dueAt,
        lastReadAt: before.readAt,
        noticedAt: after.readAt,
      } as const,
    ];
  });
}
