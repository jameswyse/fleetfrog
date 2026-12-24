import { diskShare, shownDisk } from "./disk.ts";

import type { DiskFigure } from "./disk.ts";
import type { SystemInfo, SystemUsage } from "./machine.ts";

export function usageShares(
  { cpuUsedShare, memoryUsedBytes, disks }: SystemUsage,
  system: SystemInfo | null,
  diskFigure: DiskFigure,
) {
  const disk = shownDisk(disks, diskFigure);

  return {
    cpu: cpuUsedShare,
    memory:
      memoryUsedBytes === null || system === null || system.memoryBytes === 0
        ? null
        : Math.min(1, memoryUsedBytes / system.memoryBytes),
    disk: disk && diskShare(disk),
  };
}
