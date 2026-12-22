import { Schema } from "effect";

import { MachineCollection } from "@fleetfrog/protocol/dashboard/history";
import { SessionCounts } from "@fleetfrog/protocol/domain/history";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const CollectedSessions = Schema.Struct({
  reported: Schema.Array(MachineCollection),
  held: SessionCounts,
});

export function collectedText(
  counts: typeof CollectedSessions.Type | null,
  {
    machine,
    tool,
    enabled,
  }: { readonly machine: MachineId; readonly tool: HistoryTool; readonly enabled: boolean },
) {
  const report = counts?.reported
    .find((reported) => reported.machine === machine)
    ?.counts.find((count) => count.tool === tool);

  const held = (counts?.held ?? [])
    .filter((count) => count.machine === machine && count.tool === tool)
    .reduce((total, { sessions }) => total + sessions, 0);

  const missing = enabled && report ? report.found - report.collected : 0;

  if (held === 0 && missing === 0) {
    return report ? "None found" : null;
  }

  const collected = `${held.toLocaleString()} collected`;

  return missing > 0 ? `${collected}, ${missing.toLocaleString()} not collected` : collected;
}
