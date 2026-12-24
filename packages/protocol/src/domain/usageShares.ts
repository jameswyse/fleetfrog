import type { SystemInfo, SystemUsage } from "./machine.ts";

export function usageShares(
  { cpuUsedShare, memoryUsedBytes }: SystemUsage,
  system: SystemInfo | null,
) {
  return {
    cpu: cpuUsedShare,
    memory:
      memoryUsedBytes === null || system === null || system.memoryBytes === 0
        ? null
        : Math.min(1, memoryUsedBytes / system.memoryBytes),
  };
}
