import { Schema, Struct } from "effect";

import { ActivityExample } from "./activityReport.ts";
import { addDays } from "./calendarDay.ts";
import { Amount, Count } from "./count.ts";
import { HistoryToolName } from "./history.ts";
import { UsageRange } from "./preferences.ts";
import { UsageRead } from "./usage.ts";

export const InsightsRead = Schema.Struct(Struct.omit(UsageRead.fields, ["by", "branch"]));
export type InsightsRead = typeof InsightsRead.Type;

export function previousPeriod({ from, to }: Pick<InsightsRead, "from" | "to">) {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

  return { from: addDays(from, -days), to: addDays(from, -1) };
}

export const InsightSection = Schema.Literals(["turns", "tools", "skills"]);
export type InsightSection = typeof InsightSection.Type;

const ModelChoices = Schema.Array(Schema.NullOr(Schema.String));

const InsightTotals = Schema.Struct({
  sessions: Count,
  worked: Amount,
  tokens: Amount,
  cost: Schema.NullOr(Amount),
  unpriced: Amount,
});

export const InsightOverview = Schema.Struct({
  modelChoices: ModelChoices,
  current: InsightTotals,
  previous: InsightTotals,
  days: Schema.Array(
    Schema.Struct({
      start: Schema.String,
      worked: Amount,
      cost: Schema.NullOr(Amount),
      unpriced: Amount,
    }),
  ),
  uncounted: Count,
  incomplete: Schema.Boolean,
});
export type InsightOverview = typeof InsightOverview.Type;

const Example = Schema.NullOr(ActivityExample);

export const SkillInsight = Schema.Struct({
  skill: Schema.String,
  loads: Count,
  conversations: Count,
  measured: Count,
  additions: Count,
  addedCharacters: Count,
  average: Schema.NullOr(Count),
  characters: Schema.NullOr(Count),
  first: Schema.NullOr(Count),
  latest: Schema.NullOr(Count),
  minimum: Schema.NullOr(Count),
  repeats: Count,
  compacted: Count,
  unknown: Count,
  example: Example,
  sources: Schema.Array(
    Schema.Struct({ agent: HistoryToolName, machine: Schema.NullOr(Schema.String), loads: Count }),
  ),
});
export type SkillInsight = typeof SkillInsight.Type;
export const SkillInsights = Schema.Array(SkillInsight);

const measured = {
  agent: HistoryToolName,
  count: Count,
  timed: Count,
  median: Schema.NullOr(Amount),
  known: Count,
  failed: Count,
  longest: Example,
  failure: Example,
};

export const ToolInsight = Schema.Struct({
  ...measured,
  tool: Schema.String,
  duration: Schema.NullOr(Amount),
  noMatch: Count,
  denied: Schema.optionalKey(Count),
});
export type ToolInsight = typeof ToolInsight.Type;

export const ModelInsight = Schema.Struct({
  ...measured,
  model: Schema.NullOr(Schema.String),
  cost: Schema.NullOr(Amount),
  priced: Count,
  costliest: Example,
});
export type ModelInsight = typeof ModelInsight.Type;

export const TurnTime = Schema.Struct({
  by: Schema.Literals(["total", "project", "week"]),
  id: Schema.NullOr(Schema.String),
  count: Count,
  timed: Count,
  duration: Amount,
  tools: Amount,
  longest: Example,
  longestTools: Example,
  longestOther: Example,
});
export type TurnTime = typeof TurnTime.Type;

export const InsightPeriod = Schema.Struct({
  time: Schema.Array(TurnTime),
  tools: Schema.Array(ToolInsight),
  models: Schema.Array(ModelInsight),
});
export type InsightPeriod = typeof InsightPeriod.Type;

export const InsightChoices = Schema.Struct({
  modelChoices: ModelChoices,
  repositories: Schema.Array(Schema.NullOr(Schema.String)),
  machines: Schema.Array(Schema.String),
});

export const InsightsReport = Schema.Struct({
  ...InsightChoices.fields,
  current: InsightPeriod,
  previous: InsightPeriod,
  uncounted: Count,
  incomplete: Schema.Boolean,
});
export type InsightsReport = typeof InsightsReport.Type;

export const InsightRequest = {
  ...InsightsRead.fields,
  preset: Schema.optionalKey(UsageRange),
};

export const StoredInsights = Schema.Struct({
  overview: Schema.optionalKey(InsightOverview),
  tools: Schema.optionalKey(InsightsReport),
  turns: Schema.optionalKey(InsightsReport),
  filters: Schema.optionalKey(InsightsReport),
  skills: Schema.optionalKey(SkillInsights),
});
export type StoredInsights = typeof StoredInsights.Type;
