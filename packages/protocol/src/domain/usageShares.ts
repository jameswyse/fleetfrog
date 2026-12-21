import type { SystemInfo, SystemUsage } from "./machine.ts";

export function diskUsedBytes(disk: NonNullable<SystemUsage["disk"]>) {
  return Math.max(0, disk.totalBytes - disk.freeBytes - disk.purgeableBytes);
}

function share(used: number, total: number) {
  return total === 0 ? null : Math.min(1, used / total);
}

export function usageShares(usage: SystemUsage, system: SystemInfo | null) {
  const { cpuUsedShare, memoryUsedBytes, disk } = usage;

  return {
    cpu: cpuUsedShare,
    memory:
      memoryUsedBytes === null || system === null
        ? null
        : share(memoryUsedBytes, system.memoryBytes),
    disk: disk === null ? null : share(diskUsedBytes(disk), disk.totalBytes),
  };
}
