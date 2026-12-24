import { DateTime, Schema } from "effect";

import { Amount } from "@fleetfrog/protocol/domain/count";
import { diskUsedBytes } from "@fleetfrog/protocol/domain/disk";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import { JsonColumn } from "../persistence/database.ts";

import type { MachineId, SystemInfo, SystemUsage } from "@fleetfrog/protocol/domain/machine";

const encodeUsedBytes = Schema.encodeSync(JsonColumn(Schema.Record(Schema.String, Amount)));

export function readingRow({
  machineId,
  at,
  usage,
  system,
}: {
  readonly machineId: MachineId;
  readonly at: DateTime.Utc;
  readonly usage: SystemUsage;
  readonly system: SystemInfo | null;
}) {
  return {
    machine_id: machineId,
    at: DateTime.formatIso(at),
    ...usageShares(usage, system),
    network_received: usage.networkSpeed?.receivedBytesPerSecond ?? null,
    network_sent: usage.networkSpeed?.sentBytesPerSecond ?? null,
    cpu_celsius: usage.cpuCelsius ?? null,
    disks_json: encodeUsedBytes(
      Object.fromEntries(usage.disks.map((disk) => [disk.name, diskUsedBytes(disk)])),
    ),
  };
}
