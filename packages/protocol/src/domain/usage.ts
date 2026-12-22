import { Schema } from "effect";

import { Count } from "./count.ts";
import { HistoryTool, ProjectId, Usage } from "./history.ts";
import { MachineId } from "./machine.ts";

export const UsageGrouping = Schema.Literals(["project", "machine", "model", "agent", "day"]);
export type UsageGrouping = typeof UsageGrouping.Type;

export const CalendarDay = Schema.String.check(
  Schema.isPattern(/^2\d{3}-\d{2}-\d{2}$/),
  Schema.makeFilter((day) => {
    const date = new Date(day + "T00:00:00Z");

    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
  }),
);

export function calendarDay(time: Date, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" }).format(time);
}

export function addDays(day: string, days: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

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
  from: CalendarDay,
  to: CalendarDay,
  timeZone: TimeZoneName,
  by: UsageGrouping,
  ...UsageFilters.fields,
});
export type UsageRead = typeof UsageRead.Type;

const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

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
  uncounted: Count,
});
export type UsageReport = typeof UsageReport.Type;

export function totalTokens({ input, cacheRead, cacheWrite, output }: TokenCounts) {
  return input + cacheRead + cacheWrite + output;
}
