import { Schema } from "effect";

import { UsageDay } from "./usage.ts";

export const ActionsPeriod = Schema.Struct({ from: UsageDay, to: UsageDay }).check(
  Schema.makeFilter(
    ({ from, to }) => from <= to || "The start date must be on or before the end date.",
  ),
);
export type ActionsPeriod = typeof ActionsPeriod.Type;

const totals = {
  minutes: Schema.Finite,
  grossAmount: Schema.Finite,
  discountAmount: Schema.Finite,
  netAmount: Schema.Finite,
};

export const RunnerUsage = Schema.Struct({ sku: Schema.String, ...totals });
export type RunnerUsage = typeof RunnerUsage.Type;

export const ActionsUsage = Schema.Struct({
  ...ActionsPeriod.fields,
  partial: Schema.Boolean,
  ...totals,
  repositories: Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      ...totals,
      runners: Schema.Array(RunnerUsage),
    }),
  ),
  days: Schema.Array(Schema.Struct({ day: UsageDay, ...totals })),
});
export type ActionsUsage = typeof ActionsUsage.Type;

export const ActionsResult = Schema.NullOr(
  Schema.Union([Schema.Literals(["Available", "Loading", "Unavailable"]), ActionsUsage]),
);
