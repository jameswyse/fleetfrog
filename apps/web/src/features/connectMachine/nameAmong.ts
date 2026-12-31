import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { distinguishingPrefix } from "@fleetfrog/protocol/domain/distinguishingPrefix";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function seen({ connection }: Machine, now: number) {
  if (connection._tag === "Online") {
    return "online";
  }

  return connection.lastSeenAt === null
    ? "never connected"
    : `last seen ${formatRelative(connection.lastSeenAt, now)}`;
}

export function nameAmong(machine: Machine, machines: ReadonlyArray<Machine>, now: number) {
  const name = machineLabel(machine);
  const namesakes = machines.filter((other) => machineLabel(other) === name);

  if (namesakes.length <= 1) {
    return name;
  }

  const describe = (other: Machine) =>
    (other.info.hostname === name ? "" : `${other.info.hostname}, `) + seen(other, now);

  const details = describe(machine);

  const prefix = distinguishingPrefix(
    machine.id,
    namesakes.filter((other) => describe(other) === details),
  );

  return `${name} (${details}${prefix === undefined ? "" : `, ID ${prefix}`})`;
}
