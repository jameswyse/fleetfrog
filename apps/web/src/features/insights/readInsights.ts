import { Effect, Schema, Struct } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import {
  InsightOverview,
  InsightSection,
  InsightsReport,
  SkillInsights,
  StoredInsights,
} from "@fleetfrog/protocol/domain/insights";
import { UsageDay } from "@fleetfrog/protocol/domain/usage";

import { usageRequest } from "../usage/readUsage.ts";
import { UsageScope } from "../usage/usageView.ts";

const Scope = Schema.Struct(Struct.omit(UsageScope.fields, ["branch"]));
const selection = { from: UsageDay, to: UsageDay, scope: Scope };

export function presetOf({ range, ...filters }: typeof Scope.Type) {
  return Object.keys(filters).length === 0 ? { preset: range } : {};
}

export class ReadStored extends Query.Service<ReadStored>()("web/ReadStoredInsights", {
  args: {
    owner: Schema.String,
    tab: Schema.optionalKey(InsightSection),
    range: Scope.fields.range,
  },
  success: Schema.Struct({ ...StoredInsights.fields, ...selection }),
  error: ClientError,
  staleTime: 0,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, tab, range }) {
          const scope = { range };
          const { days, timeZone } = yield* usageRequest(scope);

          const reports = yield* api.request(owner, (client) =>
            client("StoredInsights", { ...days, timeZone, preset: range, ...(tab && { tab }) }),
          );

          return { ...reports, ...days, scope };
        }),
      ),
    ),
  );
}

export class ReadOverview extends Query.Service<ReadOverview>()("web/ReadOverview", {
  args: { owner: Schema.String, ...Scope.fields },
  success: Schema.Struct({ ...InsightOverview.fields, ...selection }),
  error: ClientError,
  ...pushed,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, ...scope }) {
          const { days, timeZone, filters } = yield* usageRequest(scope);

          const report = yield* api.request(
            owner,
            (client) =>
              client("InsightOverview", { ...days, timeZone, ...filters, ...presetOf(scope) }),
            "page",
          );

          return { ...report, ...days, scope };
        }),
      ),
    ),
  );
}

export class ReadInsights extends Query.Service<ReadInsights>()("web/ReadInsights", {
  args: { owner: Schema.String, section: InsightSection, ...Scope.fields },
  success: Schema.Struct({ ...InsightsReport.fields, ...selection }),
  error: ClientError,
  ...pushed,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, section, ...scope }) {
          const { days, timeZone, filters } = yield* usageRequest(scope);

          const report = yield* api.request(
            owner,
            (client) =>
              client("Insights", { section, ...days, timeZone, ...filters, ...presetOf(scope) }),
            "page",
          );

          return { ...report, ...days, scope };
        }),
      ),
    ),
  );
}

export class ReadSkills extends Query.Service<ReadSkills>()("web/ReadSkills", {
  args: { owner: Schema.String, ...Scope.fields },
  success: Schema.Struct({ skills: SkillInsights, ...selection }),
  error: ClientError,
  ...pushed,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(
        Effect.fnUntraced(function* ({ owner, ...scope }) {
          const { days, timeZone, filters } = yield* usageRequest(scope);

          const skills = yield* api.request(
            owner,
            (client) =>
              client("SkillInsights", { ...days, timeZone, ...filters, ...presetOf(scope) }),
            "page",
          );

          return { skills, ...days, scope };
        }),
      ),
    ),
  );
}

export const refreshInsights = Command.make("web/RefreshInsights", {}, () =>
  Effect.all([
    ReadStored.invalidate(),
    ReadOverview.invalidate(),
    ReadInsights.invalidate(),
    ReadSkills.invalidate(),
  ]).pipe(Effect.as(Component.noop)),
);
