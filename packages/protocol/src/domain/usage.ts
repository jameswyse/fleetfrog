import { Schema } from "effect";

import { CalendarDay } from "./calendarDay.ts";
import { Amount, Count } from "./count.ts";
import { HistoryTool, ProjectId, SessionId, Usage } from "./history.ts";
import { MachineId } from "./machine.ts";

export const UsageGrouping = Schema.Literals(["project", "machine", "model", "agent", "day"]);
export type UsageGrouping = typeof UsageGrouping.Type;

export const UsageDay = CalendarDay.check(Schema.isPattern(/^2/u));

export const TimeZoneName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_+/-]*$/),
  Schema.makeFilter((name) => {
    try {
      return Boolean(new Intl.DateTimeFormat("en", { timeZone: name }));
    } catch {
      return false;
    }
  }),
);

export const UsageFilters = Schema.Struct({
  project: Schema.optionalKey(Schema.NullOr(ProjectId)),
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

export const TokenCounts = Schema.Struct({
  input: Amount,
  cacheRead: Amount,
  cacheWrite: Amount,
  output: Amount,
  reasoning: Schema.NullOr(Amount),
});
export type TokenCounts = typeof TokenCounts.Type;

const UsageTotal = Schema.Struct({
  sessions: Count,
  ...TokenCounts.fields,
  cost: Schema.NullOr(Amount),
  cacheSaving: Schema.NullOr(Schema.Finite),
  unpriced: Amount,
});
export type UsageTotal = typeof UsageTotal.Type;

export const UsageGroup = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  ...UsageTotal.fields,
});
export type UsageGroup = typeof UsageGroup.Type;

export const SessionUsage = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  agent: HistoryTool,
  tokens: Amount,
  cost: Schema.NullOr(Amount),
  unpriced: Amount,
});
export type SessionUsage = typeof SessionUsage.Type;

export const UsageReport = Schema.Struct({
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
  }),
  uncounted: Count,
  claudeUsageMayBeIncompleteBefore: Schema.NullOr(CalendarDay),
});
export type UsageReport = typeof UsageReport.Type;

export function totalTokens({ input, cacheRead, cacheWrite, output }: TokenCounts) {
  return input + cacheRead + cacheWrite + output;
}
