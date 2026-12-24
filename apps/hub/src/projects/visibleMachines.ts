import { Struct } from "effect";

import { Connection, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { ProjectSnapshot, VisibleMachine } from "@fleetfrog/protocol/projects";

export function visibleMachines(
  { machines }: Fleet,
  snapshot: ProjectSnapshot,
): ReadonlyArray<VisibleMachine> {
  const labels = new Map(snapshot.machines.map(({ machineId, label }) => [machineId, label]));

  return machines.flatMap(
    ({ id: machineId, info, connection, usage, purpose, links, features }) => {
      const label = labels.get(machineId);

      return label === undefined
        ? []
        : [
            {
              machineId,
              label,
              purpose,
              links,
              features,
              ...Struct.pick(info, ["hostname", "platform", "agentVersion", "system"]),
              connection: Connection.match(connection, {
                Online: Struct.omit(["capabilities"]),
                Offline: (offline) => offline,
              }),
              usage,
            },
          ];
    },
  );
}
