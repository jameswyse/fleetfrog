import { Struct } from "effect";

import { Connection, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";
import type { ProjectSnapshot, VisibleMachine } from "@fleetfrog/protocol/projects";

export function visibleMachines(
  { machines }: Fleet,
  snapshot: ProjectSnapshot,
  sessionVersions: ReadonlyArray<SessionVersion> | null,
): ReadonlyArray<VisibleMachine> {
  const labels = new Map(snapshot.machines.map(({ machineId, label }) => [machineId, label]));

  return machines.flatMap(
    ({ id: machineId, info, connection, usage, purpose, links, features, t3CodeVersion }) => {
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
              t3CodeVersion,
              ...(sessionVersions !== null && {
                sessionVersions: sessionVersions
                  .filter(({ machine }) => machine === machineId)
                  .map(Struct.omit(["machine"])),
              }),
            },
          ];
    },
  );
}
