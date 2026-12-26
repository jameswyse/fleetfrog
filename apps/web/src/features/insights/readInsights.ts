import { Effect, Schema, Struct } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { InsightsReport } from "@fleetfrog/protocol/domain/insights";
import { UsageDay } from "@fleetfrog/protocol/domain/usage";

import { usageRequest } from "../usage/readUsage.ts";
import { UsageScope } from "../usage/usageView.ts";

const Scope = Schema.Struct(Struct.omit(UsageScope.fields, ["branch"]));

export class ReadInsights extends Query.Service<ReadInsights>()("web/ReadInsights", {
  args: { owner: Schema.String, ...Scope.fields },
  success: Schema.Struct({ ...InsightsReport.fields, from: UsageDay, to: UsageDay, scope: Scope }),
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["sessions"],
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, ...scope }) {
          const { days, timeZone, filters } = yield* usageRequest(scope);

          const report = yield* api.request(owner, (client) =>
            client("Insights", { ...days, timeZone, ...filters }),
          );

          return { ...report, ...days, scope };
        }),
      ),
    ),
  );
}

export const refreshInsights = Command.make("web/RefreshInsights", {}, () =>
  ReadInsights.invalidate().pipe(Effect.as(Component.noop)),
);
