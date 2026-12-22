import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";
import { ReportedList, ReportedText } from "./reported.ts";

export const LimitWindow = Schema.Struct({
  minutes: Schema.NullOr(Count),
  name: Schema.NullOr(ReportedText),
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resetsAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type LimitWindow = typeof LimitWindow.Type;

export const LimitTool = Schema.Literals(["codex", "claude-code"]);

const home = { tool: LimitTool, home: Schema.String };

const reading = {
  plan: Schema.NullOr(ReportedText),
  windows: ReportedList(LimitWindow),
};

export const HomeLimits = Schema.TaggedUnion({
  Unchanged: home,
  Read: { ...home, account: Schema.NullOr(Schema.String), ...reading },
  NoLimits: home,
  Failed: home,
});
export type HomeLimits = typeof HomeLimits.Type;

export const LimitsTurn = Schema.TaggedUnion({
  Read: { home: Count },
  Wait: { seconds: Count },
});
export type LimitsTurn = typeof LimitsTurn.Type;

export const HeldLimits = Schema.Struct({
  ...home,
  triedAt: Schema.DateTimeUtc,
  failures: Count,
  reading: Schema.NullOr(
    Schema.Struct({
      account: Schema.NullOr(Schema.String),
      ...reading,
      readAt: Schema.DateTimeUtc,
    }),
  ),
});
export type HeldLimits = typeof HeldLimits.Type;

export const AccountLimits = Schema.Struct({
  tool: LimitTool,
  ...reading,
  readAt: Schema.DateTimeUtc,
  homes: Schema.NonEmptyArray(Schema.Struct({ machine: MachineId, home: Schema.String })),
});
export type AccountLimits = typeof AccountLimits.Type;

export const PlanLimits = Schema.Struct({
  tool: LimitTool,
  ...reading,
  readAt: Schema.DateTimeUtc,
  ageSeconds: Count,
  accountNumber: Count,
});
