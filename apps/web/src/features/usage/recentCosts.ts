import { AsyncResult } from "effect/reactivity";

import { isOutdated, loadedValue } from "#/rpc/keepLoaded.ts";

import { countingText } from "./usageLabels.ts";
import { amountOf, chartUsage, defaultRange, groupKey } from "./usageView.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { UsageFilters, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import type { Amount, UsagePeriod } from "./usageView.ts";

interface GroupCost {
  readonly cost: number | null;
  readonly amount: Amount;
  readonly days: ReadonlyArray<number>;
}

export type RecentCosts =
  | { readonly _tag: "Unavailable" }
  | {
      readonly _tag: "Loaded";
      readonly groups: ReadonlyMap<string, GroupCost>;
      readonly busiestDay: number;
      readonly doubts: ReadonlyArray<string>;
    };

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
    return AsyncResult.isFailure(result) ? { _tag: "Unavailable" } : null;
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
    _tag: "Loaded",
    groups,
    busiestDay: Math.max(0, ...[...groups.values()].flatMap(({ days }) => days)),
    doubts: [
      ...(period.uncounted > 0 ? [countingText(period.uncounted)] : []),
      ...(isOutdated([result]) ? ["Couldn’t refresh costs. This may be out of date."] : []),
    ],
  };
}

export function costRank(costs: RecentCosts | null, id: string) {
  return costs?._tag === "Loaded" ? (costs.groups.get(id)?.cost ?? null) : null;
}
