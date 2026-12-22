import { DateTime, Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { addDays, calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { rangeDays, UsagePeriod, UsageScope } from "./usageView.ts";

export class ReadUsage extends Query.Service<ReadUsage>()("web/ReadUsage", {
  args: {
    owner: Schema.String,
    by: UsageGrouping,
    ...UsageScope.fields,
  },
  success: UsagePeriod,
  error: ClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    result._tag === "Success" && result.value.uncounted > 0 ? "10 seconds" : "1 minute",
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, by, ...scope }) {
          const { range, from, to, ...filters } = scope;
          const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
          const last = to ?? calendarDay(yield* DateTime.now, DateTime.zoneMakeLocal());
          const first = from ?? addDays(last, 1 - rangeDays[range]);
          const read = { from: first, to: last, by };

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
