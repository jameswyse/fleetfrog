import { createHash } from "node:crypto";

import { Cache, DateTime, Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { agentNames } from "@fleetfrog/protocol/domain/agentNames";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { previousPeriod } from "@fleetfrog/protocol/domain/insights";
import { isOldReading, paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { totalTokens, UsageDay, type UsageReport } from "@fleetfrog/protocol/domain/usage";

import { AgentSessions } from "../agents/agentSessions.ts";
import { readMenuAccounts } from "../limits/machineLimits.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { readUsage } from "../usage/readUsage.ts";
import { history, mobileOffset, mobileZone } from "./mobileWork.ts";

import type { databaseTimeZones } from "../usage/databaseTimeZones.ts";

const periodQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    from: UsageDay,
    to: UsageDay,
    timeZone: mobileZone,
    by: Schema.Literals(["agent", "model", "project"]),
  }).check(Schema.makeFilter(({ from, to }) => from <= to)),
);

const summary = ({ total, claudeUsageMayBeIncompleteBefore }: UsageReport) => ({
  tokens: totalTokens(total),
  cost: total.cost,
  unpriced: total.unpriced,
  claudeUsageMayBeIncompleteBefore,
});

export const usagePeriod = Effect.fnUntraced(function* (
  zones: Effect.Success<typeof databaseTimeZones>,
) {
  const input = yield* periodQuery.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { from, to, by, timeZone: requested } = input.value;
  const timeZone = mobileOffset(requested)?.postgres ?? (yield* Cache.get(zones, requested));
  const before = previousPeriod({ from, to });
  const { owner } = yield* CurrentCaller;
  const projects = by === "project" ? yield* ProjectStore.use((store) => store.list(owner)) : [];
  const names = new Map<string, string>(projects.map(({ projectId, name }) => [projectId, name]));

  const label = (id: string | null) => {
    if (id === null) {
      return null;
    }

    if (by === "project") {
      return names.get(id) ?? null;
    }

    return by === "agent" && Schema.is(HistoryTool)(id) ? agentNames[id] : id;
  };

  return yield* history((reader) =>
    Effect.gen(function* () {
      const current = yield* readUsage(reader, { from, to, timeZone, by });
      const previous = yield* readUsage(reader, { ...before, timeZone, by });

      return {
        from,
        to,
        ...summary(current),
        uncounted: current.uncounted,
        previous: { ...before, ...summary(previous) },
        groups: current.groups.map((group) => ({
          id: group.id,
          label: label(group.id),
          tokens: totalTokens(group),
          cost: group.cost,
          unpriced: group.unpriced,
        })),
        series: current.series,
      };
    }),
  );
});

export const mobileLimits = Effect.gen(function* () {
  const { owner } = yield* CurrentCaller;
  const online = yield* AgentSessions.use((agents) => agents.online);
  const at = yield* DateTime.now;
  const now = at.epochMilliseconds;
  const accounts = yield* readMenuAccounts(owner, online, at);

  return {
    plans: accounts.map(({ tool, account, plan, readAt, windows, check }, index) => {
      const stale =
        isOldReading({ tool, readAt }, now) || (check !== "ready" && check !== "reading");

      return {
        id: createHash("sha256")
          .update(JSON.stringify([owner, tool, account]))
          .digest("base64url"),
        tool,
        provider: agentNames[tool],
        plan,
        account: index + 1,
        readAt: DateTime.formatIso(readAt),
        stale,
        windows: windows.map((window) => {
          const { name, minutes, usedPercent, resetsAt } = window;
          const pace = stale ? null : paceWhenRead(window, readAt, now);

          return {
            name,
            minutes,
            remaining:
              resetsAt && resetsAt.epochMilliseconds <= now ? null : Math.max(0, 100 - usedPercent),
            startsAt:
              resetsAt && minutes !== null
                ? DateTime.make(resetsAt.epochMilliseconds - minutes * 60_000).pipe(
                    Option.map(DateTime.formatIso),
                    Option.getOrNull,
                  )
                : null,
            resetsAt: resetsAt && DateTime.formatIso(resetsAt),
            pace: pace && {
              ...pace,
              runsOutAt: pace.runsOutAt && DateTime.formatIso(pace.runsOutAt),
            },
          };
        }),
      };
    }),
  };
});
