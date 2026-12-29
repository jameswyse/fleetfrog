import { DateTime } from "effect";

import { addDays } from "@fleetfrog/protocol/domain/calendarDay";

import { actionsReport } from "../github/actionsReport.ts";

import type { ActionsPeriod } from "@fleetfrog/protocol/domain/actionsUsage";

const runners = [
  ["orchard/dashboard", "Actions Linux", 0.006, 48],
  ["orchard/dashboard", "Actions macOS", 0.062, 11],
  ["orchard/dashboard", "Actions Windows", 0.01, 17],
  ["orchard/irrigation", "Actions Linux 8-core", 0.022, 23],
  ["orchard/irrigation", "Actions Linux", 0.006, 37],
  ["orchard/field-notes", "Actions macOS", 0.062, 5],
  ["meadow/weather-station", "Actions Windows", 0.01, 21],
  ["meadow/seed-library", "Actions Linux", 0.006, 14],
] as const;

export function demoActionsUsage(
  period: ActionsPeriod,
  days: ReadonlyArray<string>,
  today: string,
) {
  return actionsReport(
    period,
    days.map((day) => {
      const { day: date, month } = DateTime.toPartsUtc(DateTime.makeUnsafe(day));

      return {
        day,
        runners: runners.map(([repository, sku, price, scale], index) => {
          const minutes = Math.ceil(
            scale * (1 + Math.sin(date * 5 + month + index)) * (day === today ? 0.3 : 1),
          );

          const grossAmount = minutes * price;

          const discountAmount =
            date <= 6 || repository === "meadow/seed-library" ? grossAmount : 0;

          return {
            repository,
            sku,
            minutes,
            grossAmount,
            discountAmount,
            netAmount: grossAmount - discountAmount,
          };
        }),
      };
    }),
    { partial: false },
  );
}

export function demoActionsCost(now: DateTime.Utc) {
  const from = DateTime.formatIsoDateUtc(DateTime.startOf(now, "month"));
  const to = DateTime.formatIsoDateUtc(now);

  const days = Array.from({ length: DateTime.toPartsUtc(now).day }, (_, index) =>
    addDays(from, index),
  );

  const storage = 0.32;

  return demoActionsUsage({ from, to }, days, to).netAmount + storage;
}
