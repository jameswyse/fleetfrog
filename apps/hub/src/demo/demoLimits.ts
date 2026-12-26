import { DateTime, Struct } from "effect";

import { HomeLimits } from "@fleetfrog/protocol/domain/limits";

import { demoAgents, demoSessions } from "./demoSessionData.ts";

import type { LimitTool, LimitWindow } from "@fleetfrog/protocol/domain/limits";

import type { DemoMachine } from "./demoFleetData.ts";

const week = 7 * 24 * 60;

function weekly(usedPercent: number, hoursLeft: number, name: string | null = null) {
  return { usedPercent, hoursLeft, name };
}

const plans = {
  "claude-code": {
    plan: "Claude Ultra",
    folder: ".claude",
    limits: [weekly(56, 74), weekly(72, 74, "Fable"), weekly(30, 74, "Sonnet")],
  },
  codex: { plan: "pro", folder: ".codex", limits: [weekly(76, 60), weekly(38, 60, "Code review")] },
  "grok-build": { plan: "Premium", folder: ".grok", limits: [weekly(94, 9.5)] },
} satisfies Partial<
  Record<
    typeof LimitTool.Type,
    { plan: string; folder: string; limits: ReadonlyArray<ReturnType<typeof weekly>> }
  >
>;

function spareUse(now: DateTime.Utc) {
  const fullReset = (hours: number) => ({
    count: 1,
    name: "Full reset",
    expiresAt: DateTime.add(now, { hours }),
  });

  return {
    credits: { balance: 0, unlimited: false, paying: false },
    resets: [fullReset(36), fullReset(12 * 24)],
  };
}

export function sampleLimits(
  { key, home }: DemoMachine,
  startedAt: DateTime.Utc,
  now: DateTime.Utc,
) {
  const elapsedMinutes = (now.epochMilliseconds - startedAt.epochMilliseconds) / 60_000;

  const reset = (hoursLeft: number) => {
    const first = hoursLeft * 60;
    const periods = Math.floor((elapsedMinutes + week - first) / week);

    return DateTime.add(startedAt, { minutes: first + periods * week });
  };

  const tools = new Set(
    demoSessions.flatMap(({ machine, agent }) => (machine === key ? [demoAgents[agent].tool] : [])),
  );

  return Struct.keys(plans)
    .filter((tool) => tools.has(tool))
    .map((tool) => {
      const { plan, folder, limits } = plans[tool];

      return HomeLimits.cases.Read.make({
        tool,
        home: `${home}/${folder}`,
        account: `demo-${tool}`,
        plan,
        ...(tool === "codex" && spareUse(startedAt)),
        ...(tool === "grok-build" && {
          payAsYouGo: { used: 3.4, limit: 25, currency: "USD" },
        }),
        ...(tool === "claude-code" && {
          payAsYouGo: { used: 12.5, limit: 50, currency: "USD" },
        }),
        windows: limits.map(({ name, usedPercent, hoursLeft }): LimitWindow => ({
          name,
          minutes: week,
          usedPercent: elapsedMinutes < hoursLeft * 60 ? usedPercent : 0,
          resetsAt: reset(hoursLeft),
        })),
      });
    });
}
