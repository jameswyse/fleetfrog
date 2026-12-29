import { Effect, Schema, Struct } from "effect";

import { Count } from "@fleetfrog/protocol/domain/count";
import { Disk, diskShare } from "@fleetfrog/protocol/domain/disk";
import { fleetStats } from "@fleetfrog/protocol/domain/fleetStats";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";
import { VisibleMachine } from "@fleetfrog/protocol/projects";

import { machineFilter, operation, requestResult } from "./operation.ts";

const UsedPercent = Schema.NullOr(Count.check(Schema.isLessThanOrEqualTo(100)));

const MachineForClient = VisibleMachine.mapFields((fields) => ({
  ...fields,
  usage: Schema.NullOr(
    fields.usage.members[0].mapFields((usage) => ({
      ...usage,
      memoryUsedPercent: UsedPercent,
      disks: Schema.Array(Disk.mapFields((disk) => ({ ...disk, usedPercent: UsedPercent }))),
    })),
  ),
}));

const ComparedMachine = MachineForClient.mapFields((fields) => ({
  ...Struct.pick(fields, [
    "machineId",
    "label",
    "purpose",
    "connection",
    "sshName",
    "includeInFleetStats",
  ]),
  hostname: Schema.optionalKey(fields.hostname),
  system: Schema.NullOr(
    fields.system.members[0].mapFields(Struct.pick(["os", "cpu", "memoryBytes"])),
  ),
  usage: Schema.NullOr(
    fields.usage.members[0].mapFields(
      Struct.pick([
        "cpuUsedShare",
        "memoryUsedBytes",
        "memoryUsedPercent",
        "disks",
        "runningCodingAgents",
        "sampledAt",
      ]),
    ),
  ),
}));

const encodeMachines = Schema.encodeSync(Schema.toCodecJson(Schema.Array(MachineForClient)));

const encodeComparison = Schema.encodeSync(Schema.toCodecJson(Schema.Array(ComparedMachine)));

const usedPercent = (share: number | null) => (share === null ? null : Math.round(100 * share));

function withUsedPercent({ usage, ...machine }: VisibleMachine) {
  return {
    ...machine,
    usage: usage && {
      ...usage,
      memoryUsedPercent: usedPercent(usageShares(usage, machine.system).memory),
      disks: usage.disks.map((disk) => ({ ...disk, usedPercent: usedPercent(diskShare(disk)) })),
    },
  };
}

export const machinesList = operation(
  "machines-list",
  "read",
  [],
  "Compare machines and their latest readings. fleetStats totals the last known capacity of the returned machines, including offline machines unless includeInFleetStats is false. Each figure gives its total and the number of machines reporting it. cpuCores counts logical CPUs available to agents. sshName is the configured SSH destination. When hostname is omitted, use the label as the hostname. Give a machine ID for full details, including features, agent versions, hardware and links. Check usage.sampledAt on offline machines. memoryUsedPercent and each disk's usedPercent are whole percentages, or null if unknown. Disk usage treats purgeable space as free. usage.disks covers local disks, ZFS pools and readable LVM thin pools on Linux, and the home disk and attached writable drives on Mac. Older agents may report fewer disks. usage.runningCodingAgents counts recognised coding agent processes for the agent's user at the last sample. holdsHome marks the home disk. If thinPool names another disk in the list, count only the pool in totals. codingAgents is null until reported. Disabling repositories hides them. Disabling sessions stops collection but leaves earlier sessions readable.",
  Schema.Struct({ machine: machineFilter }),
  (client, { machine: chosen }) =>
    client("ReadMachines", chosen === undefined ? {} : { machine: chosen }).pipe(
      requestResult,
      Effect.map((machines) =>
        chosen === undefined ? machines : machines.filter(({ machineId }) => machineId === chosen),
      ),
      Effect.map((machines) => ({
        fleetStats: fleetStats(machines),
        machines:
          chosen === undefined
            ? encodeComparison(
                machines.map(withUsedPercent).map(({ hostname, label, ...machine }) => ({
                  ...machine,
                  label,
                  ...(hostname !== label && { hostname }),
                })),
              )
            : encodeMachines(machines.map(withUsedPercent)),
      })),
    ),
);
