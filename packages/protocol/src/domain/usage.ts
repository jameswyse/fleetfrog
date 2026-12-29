import { Schema } from "effect";

import { BranchKey } from "./branchKey.ts";
import { CalendarDay } from "./calendarDay.ts";
import { Amount, Count } from "./count.ts";
import {
  HistoryTool,
  HistoryToolName,
  ProjectId,
  SessionCost,
  SessionId,
  TokenCounts,
  Usage,
} from "./history.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

export const UsageGrouping = Schema.Literals([
  "agent",
  "model",
  "project",
  "repository",
  "branch",
  "machine",
  "day",
  "type",
  "speed",
]);
export type UsageGrouping = typeof UsageGrouping.Type;

export const UsageDay = CalendarDay.check(
  Schema.isPattern(/^2/u, { expected: "a day in the year 2000 or later" }),
);

export function resolvedTimeZone(name: string): string | undefined {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

const expectedTimeZone = { expected: "a time zone name such as Australia/Brisbane" };

export const TimeZoneName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_+/-]*$/, expectedTimeZone),
  Schema.makeFilter((name) => resolvedTimeZone(name) !== undefined, expectedTimeZone),
);

export const UsageFilters = Schema.Struct({
  project: Schema.optionalKey(Schema.NullOr(ProjectId)),
  repository: Schema.optionalKey(Schema.NullOr(RepositoryKey)),
  branch: Schema.optionalKey(Schema.NullOr(BranchKey)),
  machine: Schema.optionalKey(MachineId),
  model: Schema.optionalKey(Usage.fields.model),
  agent: Schema.optionalKey(HistoryTool),
});
export type UsageFilters = typeof UsageFilters.Type;

export const UsageRead = Schema.Struct({
  from: UsageDay,
  to: UsageDay,
  timeZone: TimeZoneName,
  by: UsageGrouping,
  ...UsageFilters.fields,
});
export type UsageRead = typeof UsageRead.Type;

const UsageTotal = Schema.Struct({
  sessions: Count,
  ...TokenCounts.fields,
  cost: Schema.NullOr(Amount),
  cacheSaving: Schema.NullOr(Schema.Finite),
  cacheHitRate: Schema.NullOr(Schema.Finite),
  unpriced: Amount,
});
export type UsageTotal = typeof UsageTotal.Type;

export const UsageGroup = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  ...UsageTotal.fields,
  extraForFast: Schema.optionalKey(Schema.NullOr(Amount)),
  pullRequest: Schema.optionalKey(Schema.Struct({ number: Count, url: Schema.String })),
});
export type UsageGroup = typeof UsageGroup.Type;

const SessionUsage = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  agent: HistoryToolName,
  tokens: Amount,
  cost: Schema.NullOr(Amount),
  unpriced: Amount,
  subagents: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ sessions: Count, tokens: Amount, cost: Schema.NullOr(Amount) })),
  ),
  wholeCost: Schema.optionalKey(SessionCost),
});

export const UsageReport = Schema.Struct({
  hasFast: Schema.optionalKey(Schema.Boolean),
  total: UsageTotal,
  agents: Schema.Array(UsageGroup),
  groups: Schema.Array(UsageGroup),
  series: Schema.Array(
    Schema.Struct({
      start: Schema.String,
      id: Schema.NullOr(Schema.String),
      tokens: Amount,
      cost: Schema.NullOr(Amount),
      unpriced: Amount,
    }),
  ),
  topSessions: Schema.Struct({
    cost: Schema.Array(SessionUsage),
    tokens: Schema.Array(SessionUsage),
    subagents: Schema.optionalKey(Schema.Array(SessionUsage)),
  }),
  uncounted: Count,
  claudeUsageMayBeIncompleteBefore: Schema.NullOr(CalendarDay),
});
export type UsageReport = typeof UsageReport.Type;

export function totalTokens({ input, cacheRead, cacheWrite, output }: TokenCounts) {
  return input + cacheRead + cacheWrite + output;
}
