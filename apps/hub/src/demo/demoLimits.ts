import { DateTime, Struct } from "effect";

import { HomeLimits } from "@fleetfrog/protocol/domain/limits";

import { demoAgents, demoSessions } from "./demoSessionData.ts";

import type { LimitTool, LimitWindow } from "@fleetfrog/protocol/domain/limits";

import type { DemoMachine } from "./demoFleetData.ts";

const minute = 60_000;
const session = 5 * 60;
const week = 7 * 24 * 60;

const plans = {
  "claude-code": {
    plan: "Claude Ultra",
    folder: ".claude",
    paceExponents: { [session]: 1.6, [week]: 0.6 },
  },
  codex: { plan: "pro", folder: ".codex", paceExponents: { [session]: 2.2, [week]: 1.8 } },
  "grok-build": { plan: "Premium", folder: ".grok", paceExponents: { [week]: 1.9 } },
} satisfies Partial<
  Record<
    typeof LimitTool.Type,
    {
      readonly plan: string;
      readonly folder: string;
      readonly paceExponents: Record<number, number>;
    }
  >
>;

function limitWindow(minutes: number, paceExponent: number, now: DateTime.Utc): LimitWindow {
  const length = minutes * minute;
  const elapsed = DateTime.toEpochMillis(now) % length;

  return {
    minutes,
    name: null,
    usedPercent: Math.round(100 * (elapsed / length) ** paceExponent),
    resetsAt: DateTime.add(now, { milliseconds: length - elapsed }),
  };
}

function spareUse(now: DateTime.Utc) {
  const fullReset = (hours: number) => ({
    count: 1,
    name: "Full reset",
    expiresAt: DateTime.add(now, { hours }),
  });

  return {
    credits: { balance: 1840, unlimited: false, paying: false },
    resets: [fullReset(36), fullReset(12 * 24)],
  };
}

export function sampleLimits({ key, home }: DemoMachine, now: DateTime.Utc) {
  const tools = new Set(
    demoSessions.flatMap(({ machine, agent }) => (machine === key ? [demoAgents[agent].tool] : [])),
  );

  return Struct.keys(plans)
    .filter((tool) => tools.has(tool))
    .map((tool) => {
      const { plan, folder, paceExponents } = plans[tool];

      return HomeLimits.cases.Read.make({
        tool,
        home: `${home}/${folder}`,
        account: `demo-${tool}`,
        plan,
        ...(tool === "codex" && spareUse(now)),
        ...(tool === "grok-build" && {
          payAsYouGo: { used: 3.4, limit: 25, currency: "USD" },
        }),
        windows: Object.entries(paceExponents).map(([minutes, exponent]) =>
          limitWindow(Number(minutes), exponent, now),
        ),
      });
    });
}
