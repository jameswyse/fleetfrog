import { Connection } from "@fleetfrog/protocol/domain/fleet";

import { searchedFolders } from "../machines/searchedFolders.ts";

import type { AgentUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { TailscaleDevice, TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";

import type { OnlineAgent } from "../agents/agentSessions.ts";
import type { MachineRecord } from "../machines/machineStore.ts";

export function fleetMachine(
  { rootStatuses, lastSeenAt, tailscaleNode, ...record }: MachineRecord,
  agent: OnlineAgent | undefined,
  update: AgentUpdate | null,
  tailscaleDevices: ReadonlyMap<TailscaleNodeId, TailscaleDevice>,
): Machine {
  const { discoveryRoots, archiveFolder } = searchedFolders(record);
  const statuses = new Map(rootStatuses.map(({ path, status }) => [path, status]));

  return {
    ...record,
    connection:
      agent === undefined
        ? Connection.cases.Offline.make({ lastSeenAt })
        : Connection.cases.Online.make({ since: agent.since, capabilities: agent.capabilities }),
    discoveryRoots: discoveryRoots.map((path) => ({
      path,
      status: statuses.get(path) ?? null,
    })),
    archiveFolder,
    archiveFolderStatus: archiveFolder === null ? null : (statuses.get(archiveFolder) ?? null),
    update,
    tailscale: (tailscaleNode && tailscaleDevices.get(tailscaleNode)) ?? null,
  };
}
