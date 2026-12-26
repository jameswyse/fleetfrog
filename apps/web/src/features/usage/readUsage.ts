import { DateTime, Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { daysIn, UsagePeriod, UsageScope } from "./usageView.ts";

export const usageRequest = Effect.fnUntraced(function* (scope: UsageScope) {
  const { range, from, to, ...filters } = scope;
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  const today = calendarDay(yield* DateTime.now, DateTime.zoneMakeLocal());
  const days = from !== undefined && to !== undefined ? { from, to } : daysIn(range, today);

  return { days, timeZone, filters };
});

export class ReadUsage extends Query.Service<ReadUsage>()("web/ReadUsage", {
  args: {
    owner: Schema.String,
    by: UsageGrouping,
    ...UsageScope.fields,
  },
  success: UsagePeriod,
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["sessions"],
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, by, ...scope }) {
          const { days, timeZone, filters } = yield* usageRequest(scope);
          const read = { ...days, by };

          const report = yield* api.request(owner, (client) =>
            client("Usage", { ...read, timeZone, ...filters }),
          );

          return { ...report, ...read, scope };
        }),
      ),
    ),
  );
}

export const refreshUsage = Command.make("web/RefreshUsage", {}, () =>
  ReadUsage.invalidate().pipe(Effect.as(Component.noop)),
);
