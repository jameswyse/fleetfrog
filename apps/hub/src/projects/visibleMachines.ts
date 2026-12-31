import { Struct } from "effect";

import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { Connection, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { ProjectSnapshot, VisibleMachine } from "@fleetfrog/protocol/projects";

export function visibleMachines(
  { machines }: Fleet,
  snapshot: ProjectSnapshot,
): ReadonlyArray<VisibleMachine> {
  const labels = new Map(snapshot.machines.map(({ machineId, label }) => [machineId, label]));

  return machines.flatMap(
    ({
      id: machineId,
      info,
      connection,
      usage,
      purpose,
      links,
      features,
      t3CodeVersion,
      codingAgents,
      sshName,
      includeInFleetStats,
    }) => {
      const label = labels.get(machineId);

      return label === undefined
        ? []
        : [
            {
              machineId,
              label,
              ...(sshName && { sshName }),
              includeInFleetStats,
              purpose,
              links,
              features,
              ...Struct.pick(info, [
                "hostname",
                "platform",
                "agentVersion",
                "agentCommit",
                "system",
              ]),
              connection: Connection.match(connection, {
                Online: Struct.omit(["capabilities"]),
                Offline: (offline) => offline,
              }),
              usage,
              ...(supports({ info }, "sessions") && { t3CodeVersion, codingAgents }),
            },
          ];
    },
  );
}
