import { DateTime } from "effect";

import { HomeLimits, LimitTool } from "@fleetfrog/protocol/domain/limits";

import { demoAgents, demoSessions } from "./demoSessionData.ts";

import type { LimitWindow } from "@fleetfrog/protocol/domain/limits";

import type { DemoMachine } from "./demoFleetData.ts";

const minute = 60_000;
const session = 5 * 60;
const week = 7 * 24 * 60;

const plans = {
  "claude-code": { plan: "Max 20x", folder: ".claude", usedByReset: { [session]: 62, [week]: 71 } },
  codex: { plan: "Pro", folder: ".codex", usedByReset: { [session]: 38, [week]: 54 } },
} satisfies Record<
  typeof LimitTool.Type,
  { readonly plan: string; readonly folder: string; readonly usedByReset: Record<number, number> }
>;

function limitWindow(minutes: number, usedByReset: number, now: DateTime.Utc): LimitWindow {
  const length = minutes * minute;
  const elapsed = DateTime.toEpochMillis(now) % length;

  return {
    minutes,
    name: null,
    usedPercent: Math.round((usedByReset * elapsed) / length),
    resetsAt: DateTime.add(now, { milliseconds: length - elapsed }),
  };
}

export function sampleLimits({ key, home }: DemoMachine, now: DateTime.Utc) {
  const tools = new Set(
    demoSessions.flatMap(({ machine, agent }) => (machine === key ? [demoAgents[agent].tool] : [])),
  );

  return LimitTool.literals
    .filter((tool) => tools.has(tool))
    .map((tool) => {
      const { plan, folder, usedByReset } = plans[tool];

      return HomeLimits.cases.Read.make({
        tool,
        home: `${home}/${folder}`,
        account: `demo-${tool}`,
        plan,
        windows: Object.entries(usedByReset).map(([minutes, used]) =>
          limitWindow(Number(minutes), used, now),
        ),
      });
    });
}
