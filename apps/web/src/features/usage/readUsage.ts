import { DateTime, Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { addDays, calendarDay, CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { UsageFilters, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { rangeDays, UsagePeriod, UsageRange } from "./usageView.ts";

export class ReadUsage extends Query.Service<ReadUsage>()("web/ReadUsage", {
  args: {
    owner: Schema.String,
    attempt: Schema.Int,
    range: UsageRange,
    from: Schema.optionalKey(CalendarDay),
    to: Schema.optionalKey(CalendarDay),
    by: UsageGrouping,
    ...UsageFilters.fields,
  },
  success: UsagePeriod,
  error: ClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    result._tag === "Success" && result.value.uncounted > 0 ? "10 seconds" : "1 minute",
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) =>
      Effect.fnUntraced(function* ({ owner, attempt: _, range, from, to, by, ...filters }) {
        const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
        const last = to ?? calendarDay(yield* DateTime.now, DateTime.zoneMakeLocal());
        const first = from ?? addDays(last, 1 - rangeDays[range]);
        const read = { from: first, to: last, by };

        const report = yield* api.request(owner, (client) =>
          client("Usage", { ...read, timeZone, ...filters }),
        );

        return { ...report, ...read };
      }),
    ),
  );
}
