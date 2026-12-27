import { AppRoute } from "#/app/routes.ts";
import { diskShare, diskUsedBytes, type Disk } from "@fleetfrog/protocol/domain/disk";

import { diskLabel } from "./diskNames.ts";
import { formatDiskSize, percent } from "./systemFormat.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export function describeNearlyFullDisk(disk: Disk, disksOnMachine: number) {
  const name = disksOnMachine === 1 ? "Disk" : `${diskLabel(disk)} disk`;

  return `${name} is ${percent.format(diskShare(disk) ?? 0)} full, with ${formatDiskSize(disk.totalBytes - diskUsedBytes(disk))} ${disk.purgeableBytes > 0 ? "available" : "free"}.`;
}

export function homeDiskHref(machine: Machine) {
  return machine.features.repositories
    ? AppRoute.CleanUp.href({ search: { machine: machine.id } })
    : AppRoute.Machine.href({ params: { machineId: machine.id }, search: { tab: "disk" } });
}
