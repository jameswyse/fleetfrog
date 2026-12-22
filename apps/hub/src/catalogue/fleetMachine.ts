import { Connection } from "@fleetfrog/protocol/domain/fleet";

import type { AgentUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { OnlineAgent } from "../agents/agentSessions.ts";
import type { MachineRecord } from "../machines/machineStore.ts";

export function fleetMachine(
  { rootStatuses, lastSeenAt, ...record }: MachineRecord,
  agent: OnlineAgent | undefined,
  update: AgentUpdate | null,
): Machine {
  const statuses = new Map(rootStatuses.map(({ path, status }) => [path, status]));

  return {
    ...record,
    connection:
      agent === undefined
        ? Connection.cases.Offline.make({ lastSeenAt })
        : Connection.cases.Online.make({ since: agent.since, capabilities: agent.capabilities }),
    discoveryRoots: record.discoveryRoots.map((path) => ({
      path,
      status: statuses.get(path) ?? null,
    })),
    archiveFolderStatus:
      record.archiveFolder === null ? null : (statuses.get(record.archiveFolder) ?? null),
    update,
  };
}
