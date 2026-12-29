import { DateTime, Schema } from "effect";

import { replyName } from "#replyName";

import { Amount, Count } from "./count.ts";
import { MachineId } from "./machine.ts";
import { ReportedList, ReportedText } from "./reported.ts";

export const LimitWindow = Schema.Struct({
  minutes: Schema.NullOr(Count),
  name: Schema.NullOr(ReportedText),
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resetsAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type LimitWindow = typeof LimitWindow.Type;

const LimitCredits = Schema.Struct({
  balance: Schema.NullOr(Amount),
  unlimited: Schema.Boolean,
  paying: Schema.Boolean,
});
export type LimitCredits = typeof LimitCredits.Type;

const LimitReset = Schema.Struct({
  count: Count,
  name: Schema.NullOr(ReportedText),
  expiresAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type LimitReset = typeof LimitReset.Type;

const LimitSpending = Schema.Struct({
  used: Amount,
  limit: Schema.NullOr(Amount),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
});
export type LimitSpending = typeof LimitSpending.Type;

export const LimitTool = Schema.Literals(["codex", "claude-code", "grok-build", "antigravity"]);

const home = { tool: LimitTool, home: Schema.String };

const reading = {
  plan: Schema.NullOr(ReportedText),
  windows: ReportedList(LimitWindow),
  credits: Schema.optionalKey(LimitCredits),
  resets: Schema.optionalKey(ReportedList(LimitReset)),
  payAsYouGo: Schema.optionalKey(LimitSpending),
};

export const HomeLimits = Schema.TaggedUnion({
  Unchanged: home,
  Read: {
    ...home,
    account: Schema.NullOr(Schema.String),
    ...reading,
    checkedAt: Schema.optionalKey(Schema.DateTimeUtc),
  },
  NoLimits: home,
  Failed: home,
});
export type HomeLimits = typeof HomeLimits.Type;

export const LimitsTurn = Schema.TaggedUnion({
  Read: { home: Count },
  Wait: { seconds: Count },
});
export type LimitsTurn = typeof LimitsTurn.Type;

export const LimitsReading = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  ...reading,
  readAt: Schema.DateTimeUtc,
});
export type LimitsReading = typeof LimitsReading.Type;

export const HeldLimits = Schema.Struct({
  ...home,
  triedAt: Schema.DateTimeUtc,
  failures: Count,
  pending: Schema.optionalKey(
    Schema.Struct({
      step: Schema.Literals(["asked", "reading"]),
      since: Schema.DateTimeUtc,
    }),
  ),
  reading: Schema.NullOr(LimitsReading),
});
export type HeldLimits = typeof HeldLimits.Type;

export const LimitsCheck = Schema.Literals([
  "ready",
  "reading",
  "failed",
  "machine-offline",
  "agent-outdated",
]);
export type LimitsCheck = typeof LimitsCheck.Type;

export const ResetKind = Schema.Literals(["scheduled", "early", "saved", "unknown"]);

export const PastReset = Schema.Struct({
  kind: replyName(ResetKind),
  dueAt: Schema.NullOr(Schema.DateTimeUtc),
  lastReadAt: Schema.DateTimeUtc,
  noticedAt: Schema.DateTimeUtc,
  limits: Schema.NonEmptyArray(
    Schema.Struct({
      name: LimitWindow.fields.name,
      minutes: LimitWindow.fields.minutes,
      usedPercent: LimitWindow.fields.usedPercent,
    }),
  ),
});
export type PastReset = typeof PastReset.Type;

export const AccountLimits = Schema.Struct({
  key: Schema.String,
  tool: replyName(LimitTool),
  ...reading,
  readAt: Schema.DateTimeUtc,
  pastResets: Schema.Array(PastReset),
  check: LimitsCheck,
  homes: Schema.NonEmptyArray(Schema.Struct({ machine: MachineId, home: Schema.String })),
});
export type AccountLimits = typeof AccountLimits.Type;

export const PlanLimits = Schema.Struct({
  tool: replyName(LimitTool),
  ...reading,
  pastResets: Schema.Array(PastReset),
  readAt: Schema.DateTimeUtc,
  ageSeconds: Count,
  accountNumber: Count,
});

const minuteMillis = 60 * 1000;
const passedBeforePredicting = 0.1;

export function isOldReading(
  { tool, readAt }: Pick<AccountLimits, "tool" | "readAt">,
  now: number,
) {
  const minutes = tool === "grok-build" ? 120 : 20;

  return now - DateTime.toEpochMillis(readAt) >= minutes * minuteMillis;
}

export function paceWhenRead(
  { minutes, usedPercent, resetsAt }: LimitWindow,
  readAt: DateTime.Utc,
  now: number,
) {
  if (minutes === null || resetsAt === null || usedPercent >= 100) {
    return null;
  }

  const endsAt = DateTime.toEpochMillis(resetsAt);
  const length = minutes * minuteMillis;
  const startedAt = endsAt - length;
  const elapsed = DateTime.toEpochMillis(readAt) - startedAt;
  const passed = elapsed / length;

  if (endsAt <= now || !(passed >= passedBeforePredicting && passed < 1)) {
    return null;
  }

  const difference = Math.round(usedPercent) - Math.round(passed * 100);

  return {
    passed,
    difference,
    runsOutAt:
      difference > 0 ? DateTime.makeUnsafe(startedAt + elapsed / (usedPercent / 100)) : null,
  };
}

const isPast = (at: DateTime.Utc | null, now: number) =>
  at !== null && DateTime.toEpochMillis(at) <= now;

export function creditsAndResetsAt(
  { windows, credits, resets }: Pick<AccountLimits, "windows" | "credits" | "resets">,
  now: number,
): Pick<AccountLimits, "credits" | "resets"> {
  const mostUsed = Math.max(...windows.map(({ usedPercent }) => usedPercent));

  const stillUsedUp = windows.some(
    ({ usedPercent, resetsAt }) => usedPercent === mostUsed && !isPast(resetsAt, now),
  );

  return {
    ...(credits && { credits: { ...credits, paying: credits.paying && stillUsedUp } }),
    ...(resets && { resets: resets.filter(({ expiresAt }) => !isPast(expiresAt, now)) }),
  };
}
