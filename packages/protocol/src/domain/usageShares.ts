import type { SystemInfo, SystemUsage } from "./machine.ts";

function share(used: number, total: number) {
  return total === 0 ? null : Math.min(1, Math.max(0, used / total));
}

export function usageShares(usage: SystemUsage, system: SystemInfo | null) {
  const { cpuUsedShare, memoryUsedBytes, disk } = usage;

  return {
    cpu: cpuUsedShare,
    memory:
      memoryUsedBytes === null || system === null
        ? null
        : share(memoryUsedBytes, system.memoryBytes),
    disk:
      disk === null
        ? null
        : share(disk.totalBytes - disk.freeBytes - disk.purgeableBytes, disk.totalBytes),
  };
}
