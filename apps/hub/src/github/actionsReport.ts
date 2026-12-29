import { Array as Arr, Schema } from "effect";

import {
  RunnerUsage,
  type ActionsPeriod,
  type ActionsUsage,
} from "@fleetfrog/protocol/domain/actionsUsage";

export const BilledRunner = Schema.Struct({
  repository: Schema.String,
  ...RunnerUsage.fields,
});
export type BilledRunner = typeof BilledRunner.Type;

export interface BillingDay {
  readonly day: string;
  readonly runners: ReadonlyArray<BilledRunner>;
}

function totals(rows: ReadonlyArray<RunnerUsage>) {
  const sum = (key: Exclude<keyof RunnerUsage, "sku">) =>
    Number(rows.reduce((total, row) => total + row[key], 0).toFixed(8));

  return {
    minutes: sum("minutes"),
    grossAmount: sum("grossAmount"),
    discountAmount: sum("discountAmount"),
    netAmount: sum("netAmount"),
  };
}

const byCost = (
  a: { netAmount: number; minutes: number },
  b: { netAmount: number; minutes: number },
) => b.netAmount - a.netAmount || b.minutes - a.minutes;

export function actionsReport(
  period: ActionsPeriod,
  days: ReadonlyArray<BillingDay>,
  { partial }: { readonly partial: boolean },
): ActionsUsage {
  const rows = days.flatMap(({ runners }) => runners);

  return {
    ...period,
    partial,
    ...totals(rows),
    repositories: Object.entries(Arr.groupBy(rows, (row) => row.repository))
      .map(([repository, usage]) => ({
        repository,
        ...totals(usage),
        runners: Object.entries(Arr.groupBy(usage, (row) => row.sku))
          .map(([sku, items]) => ({
            sku,
            ...totals(items),
          }))
          .toSorted(byCost),
      }))
      .toSorted(byCost),
    days: Object.entries(Arr.groupBy(days, (row) => row.day))
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([day, reports]) => ({
        day,
        ...totals(reports.flatMap(({ runners }) => runners)),
      })),
  };
}
