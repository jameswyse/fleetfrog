import { Struct } from "effect";

import { Connection, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { ProjectSnapshot, VisibleMachine } from "@fleetfrog/protocol/projects";

export function privateLink({ address }: { readonly address: string }) {
  const url = new URL(address);

  return address !== url.origin && address !== url.origin + "/";
}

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
    }) => {
      const label = labels.get(machineId);

      return label === undefined
        ? []
        : [
            {
              machineId,
              label,
              purpose,
              links: links.filter((link) => !privateLink(link)),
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
              codingAgents,
            },
          ];
    },
  );
}
