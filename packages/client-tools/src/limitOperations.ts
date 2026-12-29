import { Effect, Schema } from "effect";

import { LimitTool } from "@fleetfrog/protocol/domain/limits";

import { PlanLimitsDenied } from "./clientFailure.ts";
import { operation, requestResult } from "./operation.ts";
import { describePlans } from "./planPace.ts";

export const limitsRefresh = operation(
  "limits-refresh",
  "additive",
  [],
  "Ask online machines for fresh plan limits. Needs session access across all projects. Read limits-show later.",
  Schema.Struct({}),
  (client) =>
    client("RefreshLimits", {}).pipe(
      requestResult,
      Effect.catchTag("Denied", () => new PlanLimitsDenied()),
      Effect.as({ requested: true }),
    ),
);

export const limitsShow = operation(
  "limits-show",
  "read",
  [],
  "Show the latest Claude, Codex, Grok and Antigravity plan limits from the last week. Requires access to sessions in all projects. For each window, usedPercent shows the percentage used, and resetsAt is null if unknown. runsOutAt estimates when it runs out if use goes on at the same pace, so a past time means it may have. null means it's on course to last or there's no estimate. For Codex, credits.balance counts credits and can be zero. A null balance means credits are unlimited or the amount is unknown. paying is true when included use has run out and credits pay for further work. False can also mean Codex didn't say. resets lists the limit resets the owner can still use on a Codex account. A null name means Codex gave only a count, and a named reset with a null expiresAt doesn't expire. The other agents don't report resets, so a missing list doesn't mean there are none. Only the owner can use a reset. payAsYouGo appears when a Claude or Grok account can pay for extra use with money. used and limit are in currency. A null limit means there is none or it wasn't reported. pastResets lists what reset in the last 90 days, newest first. kind is scheduled, early if it came before dueAt, saved if the owner spent a saved reset, or unknown if the provider gave no reset time. It happened between lastReadAt and noticedAt. usedPercent is how much was used by then. Limits shorter than a day list only early resets. Check ageSeconds before relying on a reading. Antigravity's come from T3 Code, so they can be older than the rest. Account numbers apply only to this result.",
  Schema.Struct({ agent: Schema.optionalKey(LimitTool) }),
  (client, { agent }) =>
    client("PlanLimits", {}).pipe(
      requestResult,
      Effect.catchTag("Denied", () => new PlanLimitsDenied()),
      Effect.map((accounts) => ({
        accounts: describePlans(
          accounts.filter(({ tool }) => agent === undefined || tool === agent),
        ),
      })),
    ),
);
