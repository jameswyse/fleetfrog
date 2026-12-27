import { Schema } from "effect";

import { colorsFor, SeriesColor, totalColor } from "#/ui/seriesColors.ts";
import { addDays } from "@fleetfrog/protocol/domain/calendarDay";
import { UsageRange } from "@fleetfrog/protocol/domain/preferences";
import {
  totalTokens,
  UsageDay,
  UsageFilters,
  UsageGrouping,
  UsageReport,
} from "@fleetfrog/protocol/domain/usage";

import type { UsageMeasure, UsageSort } from "@fleetfrog/protocol/domain/preferences";
import type { UsageGroup, UsageTotal } from "@fleetfrog/protocol/domain/usage";

export const defaultRange = "month";
export const defaultGrouping = "project";

export const filterNames = [
  "agent",
  "model",
  "project",
  "repository",
  "branch",
  "machine",
] as const satisfies ReadonlyArray<keyof UsageFilters>;
export type FilterName = (typeof filterNames)[number];

const rangeDays = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
} satisfies Record<UsageRange, number>;

export const isUsageDay = Schema.is(UsageDay);

export interface UsageDays {
  readonly from: string;
  readonly to: string;
}

export function chosenDays({ from, to }: Partial<UsageDays>) {
  return isUsageDay(from) && isUsageDay(to) && from <= to ? { from, to } : null;
}

export function daysIn(range: UsageRange, today: string): UsageDays {
  return { from: addDays(today, 1 - rangeDays[range]), to: today };
}

export const defaultMeasure = "cost";

export const UsageScope = Schema.Struct({
  range: UsageRange,
  from: Schema.optionalKey(UsageDay),
  to: Schema.optionalKey(UsageDay),
  ...UsageFilters.fields,
});
export type UsageScope = typeof UsageScope.Type;

export const isSameScope = Schema.toEquivalence(UsageScope);

export const UsagePeriod = Schema.Struct({
  ...UsageReport.fields,
  scope: UsageScope,
  from: UsageDay,
  to: UsageDay,
  by: UsageGrouping,
});
export type UsagePeriod = typeof UsagePeriod.Type;

export function shownMeasure(
  { total }: Pick<UsagePeriod, "total">,
  chosen: UsageMeasure = defaultMeasure,
) {
  return total.cost === null ? "tokens" : chosen;
}

type GroupId = UsageGroup["id"];

export interface ChartSeries {
  readonly color: SeriesColor | null;
  readonly ids: ReadonlyArray<GroupId>;
}

export interface Amount {
  readonly value: number;
  readonly unpriced: number;
  readonly rounded?: number;
}

export interface ChartSlot {
  readonly start: string;
  readonly total: Amount;
  readonly values: ReadonlyArray<Amount>;
}

const chartedGroups = 6;
const nothing: Amount = { value: 0, unpriced: 0 };

export function addAmounts(left: Amount, right: Amount): Amount {
  return { value: left.value + right.value, unpriced: left.unpriced + right.unpriced };
}

export function measuredAmount(
  measure: UsageMeasure,
  { tokens, cost, unpriced }: Pick<UsageTotal, "cost" | "unpriced"> & { readonly tokens: number },
): Amount {
  return measure === "cost" ? { value: cost ?? 0, unpriced } : { value: tokens, unpriced: 0 };
}

export function amountOf(measure: UsageMeasure, row: UsageTotal) {
  return measuredAmount(measure, { ...row, tokens: totalTokens(row) });
}

export function isBreakdown(by: UsageGrouping): by is "type" | "speed" {
  return by === "type" || by === "speed";
}

export function roundedCosts(amounts: ReadonlyArray<Amount>, total: Amount) {
  const cents = (value: number) => Number((value * 100).toPrecision(15));

  const target =
    total.unpriced > 0 || total.value < 0.01
      ? Math.floor(cents(total.value))
      : Math.round(cents(total.value));

  const parts = amounts.map((amount) => {
    const exact = cents(amount.value);
    const allocated = Math.floor(exact);

    return { amount, allocated, fraction: exact - allocated };
  });

  let remaining = target - parts.reduce((sum, part) => sum + part.allocated, 0);

  const order = parts
    .filter((part) => part.fraction > 0)
    .toSorted(
      (a, b) =>
        Number(a.amount.unpriced > 0) - Number(b.amount.unpriced > 0) || b.fraction - a.fraction,
    );

  for (const part of order) {
    if (remaining <= 0) {
      break;
    }

    const extra = part.amount.unpriced > 0 ? Math.min(part.fraction, remaining) : 1;
    part.allocated += extra;
    remaining -= extra;
  }

  return parts.map(({ amount, allocated }) => ({
    ...amount,
    rounded: Number((allocated / 100).toFixed(12)),
  }));
}

export function breakdownCosts({ by, groups, total }: UsagePeriod) {
  if (!isBreakdown(by)) {
    return undefined;
  }

  const rounded = roundedCosts(
    groups.map((row) => amountOf("cost", row)),
    amountOf("cost", total),
  );

  return new Map(groups.map(({ id }, index) => [id, rounded[index]]));
}

export function groupKey(id: GroupId) {
  return id ?? "none";
}

export const SeriesColors = Schema.Record(Schema.String, SeriesColor);
export type SeriesColors = typeof SeriesColors.Type;

export function largestFirst(groups: ReadonlyArray<UsageGroup>, measure: UsageMeasure) {
  return groups.toSorted(
    (left, right) =>
      amountOf(measure, right).value - amountOf(measure, left).value ||
      groupKey(left.id).localeCompare(groupKey(right.id)),
  );
}

function chartedKeys({ by, groups }: Pick<UsagePeriod, "by" | "groups">, measure: UsageMeasure) {
  const most = groups.length === chartedGroups + 1 ? groups.length : chartedGroups;
  const charted = new Map<string, ReadonlyArray<SeriesColor>>();

  for (const { id } of largestFirst(groups, measure)) {
    const choices = colorsFor(by, id);
    const sharing = [...charted.values()].filter(([first]) => first === choices[0]).length;

    if (charted.size < most && sharing < choices.length) {
      charted.set(groupKey(id), choices);
    }
  }

  return charted;
}

export function assignColors(
  held: SeriesColors,
  period: Pick<UsagePeriod, "by" | "groups">,
  measure: UsageMeasure,
): SeriesColors {
  if (period.by === "day") {
    return held;
  }

  const charted = chartedKeys(period, measure);
  const holders = new Map(Object.entries(held).map(([key, color]) => [color, key]));

  for (const [key, choices] of charted) {
    if (choices.some((color) => holders.get(color) === key)) {
      continue;
    }

    const color =
      choices.find((choice) => !holders.has(choice)) ??
      choices.find((choice) => !charted.has(holders.get(choice) ?? ""));

    if (color !== undefined) {
      holders.set(color, key);
    }
  }

  return Object.fromEntries([...holders].map(([color, key]) => [key, color]));
}

export function chartedColors(
  held: SeriesColors,
  period: Pick<UsagePeriod, "by" | "groups">,
  measure: UsageMeasure,
): SeriesColors {
  const charted = chartedKeys(period, measure);

  return Object.fromEntries(
    Object.entries(assignColors(held, period, measure)).filter(([key]) => charted.has(key)),
  );
}

export function dayColor({ agents }: Pick<UsagePeriod, "agents">): SeriesColor {
  const [first = totalColor] = agents.length === 1 ? colorsFor("agent", agents[0]?.id ?? null) : [];

  return first;
}

const mostDailySlots = 124;

export type ChartStep = "hour" | "day" | "month";

export function chartStep({ from, to }: UsageDays): ChartStep {
  if (from === to) {
    return "hour";
  }

  return addDays(from, mostDailySlots) > to ? "day" : "month";
}

const monthOf = (day: string) => day.slice(0, 7);

export function slotStarts({ from, to }: UsageDays, step: ChartStep) {
  if (step === "hour") {
    return Array.from({ length: 24 }, (_, hour) => `${from}T${String(hour).padStart(2, "0")}:00`);
  }

  const days = [];

  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push(day);
  }

  return step === "month" ? [...new Set(days.map(monthOf))] : days;
}

export function usageSlots(
  period: Pick<UsagePeriod, "from" | "to" | "series">,
  { measure, series }: { measure: UsageMeasure; series: ReadonlyArray<ReadonlyArray<GroupId>> },
) {
  const seriesOf = new Map(series.flatMap((ids, index) => ids.map((id) => [id, index])));
  const step = chartStep(period);

  const slots = new Map(
    slotStarts(period, step).map((start) => [
      start,
      { start, total: nothing, values: series.map(() => nothing) },
    ]),
  );

  for (const point of period.series) {
    const slot = slots.get(step === "month" ? monthOf(point.start) : point.start);
    const index = seriesOf.get(point.id);

    if (slot && index !== undefined) {
      const amount = measuredAmount(measure, point);
      slot.total = addAmounts(slot.total, amount);
      slot.values[index] = addAmounts(slot.values[index] ?? nothing, amount);
    }
  }

  return { step, slots: [...slots.values()] satisfies ReadonlyArray<ChartSlot> };
}

export function chartUsage(
  period: UsagePeriod,
  { colors, measure }: { colors: SeriesColors; measure: UsageMeasure },
) {
  const { by, groups } = period;
  const idOf = new Map(groups.map(({ id }) => [colors[groupKey(id)], id]));

  const charted = SeriesColor.literals.flatMap((color): ChartSeries[] => {
    const id = idOf.get(color);

    return id === undefined ? [] : [{ color, ids: [id] }];
  });

  const rest = groups.filter(({ id }) => colors[groupKey(id)] === undefined).map(({ id }) => id);

  const series: ReadonlyArray<ChartSeries> =
    by === "day"
      ? [{ color: dayColor(period), ids: groups.map(({ id }) => id) }]
      : rest.length > 0
        ? [...charted, { color: null, ids: rest }]
        : charted;

  return { series, ...usageSlots(period, { measure, series: series.map(({ ids }) => ids) }) };
}

export function labelledSlots(count: number, labelsThatFit: number) {
  const every = Math.min(count, Math.ceil(count / labelsThatFit));
  const first = Math.floor(((count - 1) % every) / 2);

  return Array.from({ length: Math.ceil(count / every) }, (_, index) => first + index * every);
}

export function axisTop(peak: number) {
  const power = 10 ** Math.floor(Math.log10(peak > 0 ? peak : 1));

  return power * ([1, 2, 3, 4, 5, 6, 8].find((step) => step * power >= peak) ?? 10);
}

export function sortGroups(
  groups: ReadonlyArray<UsageGroup>,
  options: {
    readonly sort: UsageSort;
    readonly ascending: boolean;
    readonly name: (id: GroupId) => string;
  },
) {
  const { sort, ascending, name } = options;

  const amount = (group: UsageGroup) =>
    sort === "tokens" ? totalTokens(group) : sort === "name" ? 0 : (group[sort] ?? -Infinity);

  return groups.toSorted((left, right) => {
    const order =
      sort === "name" ? name(left.id).localeCompare(name(right.id)) : amount(left) - amount(right);

    return ascending ? order : -order;
  });
}

type Drillable = Exclude<UsageGrouping, "type" | "speed">;

const nextGrouping = {
  project: ["model", "machine", "day"],
  repository: ["model", "machine", "day"],
  branch: ["model", "machine", "day"],
  machine: ["project", "model", "day"],
  model: ["project", "machine", "day"],
  agent: ["model", "project", "day"],
  day: ["project", "model", "machine"],
} satisfies Record<Drillable, ReadonlyArray<Drillable>>;

export function groupingAfter(chosen: Drillable, filters: UsageFilters) {
  return (
    nextGrouping[chosen].find(
      (grouping) => grouping === "day" || filters[grouping] === undefined,
    ) ?? "day"
  );
}
