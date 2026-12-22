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
  { machine, tool }: { readonly machine: MachineId; readonly tool: HistoryTool },
) {
  const reported = counts?.reported
    .find((report) => report.machine === machine)
    ?.counts.some((count) => count.tool === tool);

  const held = (counts?.held ?? [])
    .filter((count) => count.machine === machine && count.tool === tool)
    .reduce((total, { sessions }) => total + sessions, 0);

  return held === 0 && !reported ? null : `${held.toLocaleString()} collected`;
}
