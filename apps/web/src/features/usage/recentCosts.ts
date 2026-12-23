import { loadedValue } from "#/rpc/keepLoaded.ts";

import { amountOf, chartUsage, defaultRange, groupKey } from "./usageView.ts";

import type { AsyncResult } from "effect/reactivity";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { UsageFilters, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import type { Amount, UsagePeriod } from "./usageView.ts";

interface GroupCost {
  readonly cost: number | null;
  readonly amount: Amount;
  readonly days: ReadonlyArray<number>;
}

export interface RecentCosts {
  readonly groups: ReadonlyMap<string, GroupCost>;
  readonly busiestDay: number;
  readonly total: Amount;
  readonly uncounted: number;
}

export function recentUsage(owner: string, by: UsageGrouping, filters: UsageFilters = {}) {
  return { owner, range: defaultRange, by, ...filters } as const;
}

export function usesCosts({
  sort,
  hiddenColumns,
}: {
  readonly sort: { readonly by: string } | null;
  readonly hiddenColumns: ReadonlyArray<string>;
}) {
  return sort?.by === "cost" || !hiddenColumns.includes("cost");
}

export function recentCosts(
  result: AsyncResult.AsyncResult<UsagePeriod, ClientError>,
): RecentCosts | null {
  const period = loadedValue(result);

  if (period === null) {
    return null;
  }

  const listed = period.groups.filter(({ id }) => id !== null);
  const colors = listed.map(({ id }) => groupKey(id));
  const { slots } = chartUsage({ ...period, groups: listed }, { colors, measure: "cost" });

  const groups = new Map(
    listed.map((group, index) => [
      groupKey(group.id),
      {
        cost: group.cost,
        amount: amountOf("cost", group),
        days: slots.map(({ values }) => values[index]?.value ?? 0),
      },
    ]),
  );

  return {
    groups,
    busiestDay: Math.max(0, ...[...groups.values()].flatMap(({ days }) => days)),
    total: amountOf("cost", period.total),
    uncounted: period.uncounted,
  };
}

export function costRank(costs: RecentCosts | null, id: string) {
  return costs?.groups.get(id)?.cost ?? null;
}
