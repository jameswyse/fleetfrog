import { Schema } from "effect";

import { addDays } from "@fleetfrog/protocol/domain/calendarDay";
import { usageColumns } from "@fleetfrog/protocol/domain/preferences";
import {
  totalTokens,
  UsageDay,
  UsageFilters,
  UsageGrouping,
  UsageReport,
} from "@fleetfrog/protocol/domain/usage";

import type { UsageGroup, UsageTotal } from "@fleetfrog/protocol/domain/usage";

export const UsageRange = Schema.Literals(["today", "week", "month", "quarter"]);
export type UsageRange = typeof UsageRange.Type;

export const defaultRange = "month";
export const defaultGrouping = "project";

export const filterNames = [
  "agent",
  "model",
  "project",
  "machine",
] as const satisfies ReadonlyArray<keyof UsageFilters>;
export type FilterName = (typeof filterNames)[number];

const rangeDays = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
} satisfies Record<UsageRange, number>;

export interface UsageDays {
  readonly from: string;
  readonly to: string;
}

export function daysIn(range: UsageRange, today: string): UsageDays {
  return { from: addDays(today, 1 - rangeDays[range]), to: today };
}

export const UsageMeasure = Schema.Literals(["cost", "tokens"]);
export type UsageMeasure = typeof UsageMeasure.Type;
export const defaultMeasure = "cost";

export const UsageSort = Schema.Literals([
  "name",
  ...UsageMeasure.literals,
  "sessions",
  ...usageColumns,
]);
export type UsageSort = typeof UsageSort.Type;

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
  readonly color: number | null;
  readonly ids: ReadonlyArray<GroupId>;
}

export interface Amount {
  readonly value: number;
  readonly unpriced: number;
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

export function groupKey(id: GroupId) {
  return id ?? "none";
}

export function assignColors(
  held: ReadonlyArray<string>,
  { by, groups }: Pick<UsagePeriod, "by" | "groups">,
  measure: UsageMeasure,
): ReadonlyArray<string> {
  if (by === "day") {
    return held;
  }

  const wanted = groups
    .toSorted((left, right) => amountOf(measure, right).value - amountOf(measure, left).value)
    .slice(0, chartedGroups)
    .map(({ id }) => groupKey(id));

  const colors = [...held];

  for (const key of wanted) {
    if (colors.includes(key)) {
      continue;
    }

    const free = colors.findIndex((other) => !wanted.includes(other));

    if (colors.length < chartedGroups) {
      colors.push(key);
    } else {
      colors[free] = key;
    }
  }

  return colors;
}

const mostDailySlots = 124;

export type ChartStep = "hour" | "day" | "month";

function chartStep({ from, to }: UsageDays): ChartStep {
  if (from === to) {
    return "hour";
  }

  return addDays(from, mostDailySlots) > to ? "day" : "month";
}

const monthOf = (day: string) => day.slice(0, 7);

function slotStarts({ from, to }: UsageDays, step: ChartStep) {
  if (step === "hour") {
    return Array.from({ length: 24 }, (_, hour) => `${from}T${String(hour).padStart(2, "0")}:00`);
  }

  const days = [];

  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push(day);
  }

  return step === "month" ? [...new Set(days.map(monthOf))] : days;
}

export function chartUsage(
  period: UsagePeriod,
  { colors, measure }: { colors: ReadonlyArray<string>; measure: UsageMeasure },
) {
  const { by, groups, series: points } = period;
  const present = new Map(groups.map(({ id }) => [groupKey(id), id]));

  const charted = colors.flatMap((key, color): ChartSeries[] => {
    const id = present.get(key);

    return id === undefined ? [] : [{ color, ids: [id] }];
  });

  const rest = groups.filter(({ id }) => !colors.includes(groupKey(id))).map(({ id }) => id);

  const series: ReadonlyArray<ChartSeries> =
    by === "day"
      ? [{ color: 0, ids: groups.map(({ id }) => id) }]
      : rest.length > 0
        ? [...charted, { color: null, ids: rest }]
        : charted;

  const seriesOf = new Map(series.flatMap(({ ids }, index) => ids.map((id) => [id, index])));

  const step = chartStep(period);

  const slots = new Map(
    slotStarts(period, step).map((start) => [
      start,
      { start, total: nothing, values: series.map(() => nothing) },
    ]),
  );

  for (const point of points) {
    const slot = slots.get(step === "month" ? monthOf(point.start) : point.start);
    const index = seriesOf.get(point.id);

    if (slot && index !== undefined) {
      const amount = measuredAmount(measure, point);
      slot.total = addAmounts(slot.total, amount);
      slot.values[index] = addAmounts(slot.values[index] ?? nothing, amount);
    }
  }

  return { step, series, slots: [...slots.values()] satisfies ReadonlyArray<ChartSlot> };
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

const nextGrouping = {
  project: ["model", "machine", "day"],
  machine: ["project", "model", "day"],
  model: ["project", "machine", "day"],
  agent: ["model", "project", "day"],
  day: ["project", "model", "machine"],
} satisfies Record<UsageGrouping, ReadonlyArray<UsageGrouping>>;

export function groupingAfter(chosen: UsageGrouping, filters: UsageFilters) {
  return (
    nextGrouping[chosen].find(
      (grouping) => grouping === "day" || filters[grouping] === undefined,
    ) ?? "day"
  );
}
