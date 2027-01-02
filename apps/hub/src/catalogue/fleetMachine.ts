import { Struct } from "effect";

import { Connection } from "@fleetfrog/protocol/domain/fleet";

import { searchedFolders } from "../machines/searchedFolders.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { TailscaleDevice, TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";

import type { OnlineAgent } from "../agents/agentSessions.ts";
import type { MachineRecord } from "../machines/machineStore.ts";

export function fleetMachine(
  {
    rootStatuses,
    lastPermissions,
    lastSeenAt,
    tailscaleNode,
    allowsT3Projects,
    allowsSkills,
    libraryFolders,
    ...record
  }: MachineRecord,
  agent: OnlineAgent | undefined,
  tailscaleDevices: ReadonlyMap<TailscaleNodeId, TailscaleDevice>,
): Machine {
  const { discoveryRoots, archiveFolder } = searchedFolders(record);
  const statuses = new Map(rootStatuses.map((root) => [root.path, root]));
  const archive = archiveFolder === null ? undefined : statuses.get(archiveFolder);

  return {
    ...record,
    ...(allowsT3Projects !== null && { allowsT3Projects }),
    ...(allowsSkills !== null && { allowsSkills }),
    ...(libraryFolders !== null && { libraryFolders }),
    connection:
      agent === undefined
        ? Connection.cases.Offline.make({ lastSeenAt, ...(lastPermissions && { lastPermissions }) })
        : Connection.cases.Online.make({
            since: agent.since,
            capabilities: Struct.omit(agent.capabilities, ["linkGroup"]),
          }),
    discoveryRoots: discoveryRoots.map((path) => statuses.get(path) ?? { path, status: null }),
    trash: record.allowsRepositories ? record.trash : [],
    archiveFolder,
    archiveFolderStatus: archive?.status ?? null,
    ...(archive?.resolvedPath && { resolvedArchiveFolder: archive.resolvedPath }),
    tailscale: (tailscaleNode && tailscaleDevices.get(tailscaleNode)) ?? null,
  };
}
