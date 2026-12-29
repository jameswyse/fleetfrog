import type { SystemInfo, SystemUsage } from "./machine.ts";

export function usageShares(
  { cpuUsedShare, memoryUsedBytes, gpuUsedShare }: SystemUsage,
  system: SystemInfo | null,
) {
  return {
    cpu: cpuUsedShare,
    gpu: gpuUsedShare ?? null,
    memory:
      memoryUsedBytes === null || system === null || system.memoryBytes === 0
        ? null
        : Math.min(1, memoryUsedBytes / system.memoryBytes),
  };
}
