import { Schema } from "effect";

import { MachineCollection } from "@fleetfrog/protocol/dashboard/history";
import { SessionCounts } from "@fleetfrog/protocol/domain/history";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const CollectedSessions = Schema.Struct({
  reported: Schema.Array(MachineCollection),
  held: SessionCounts,
});

export const CollectedText = Schema.Struct({
  sessions: Schema.String,
  days: Schema.NullOr(Schema.String),
});

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function describeDays(held: ReadonlyArray<{ startedAt: string | null; activeAt: string | null }>) {
  const times = held
    .flatMap(({ startedAt, activeAt }) => [startedAt, activeAt])
    .flatMap((time) => (time === null ? [] : [Date.parse(time)]));

  return times.length === 0 ? null : day.formatRange(Math.min(...times), Math.max(...times));
}

const countSessions = (sessions: number) => `${sessions.toLocaleString()} collected`;

export const longCollectedText: typeof CollectedText.Type = {
  sessions: countSessions(10_000),
  days: day.formatRange(new Date(2025, 8, 28), new Date(2026, 8, 28)),
};

export function collectedText(
  counts: typeof CollectedSessions.Type | null,
  { machine, tool }: { readonly machine: MachineId; readonly tool: HistoryTool },
): typeof CollectedText.Type | null {
  const reported = counts?.reported
    .find((report) => report.machine === machine)
    ?.counts.some((count) => count.tool === tool);

  const held = (counts?.held ?? []).filter(
    (count) => count.machine === machine && count.tool === tool,
  );

  if (held.length === 0 && !reported) {
    return null;
  }

  const sessions = held.reduce((total, count) => total + count.sessions, 0);

  return { sessions: countSessions(sessions), days: describeDays(held) };
}
