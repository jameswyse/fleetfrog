import { plural } from "#/ui/plural.ts";
import { diskUsedBytes } from "@fleetfrog/protocol/domain/usageShares";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SystemInfo } from "@fleetfrog/protocol/domain/machine";

import type { ReadingMetric } from "./readingSeries.ts";

const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const twoDecimals = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

interface Size {
  readonly value: string;
  readonly unit: "GB" | "TB";
}

const formatSize = ({ value, unit }: Size) => `${value} ${unit}`;

const formatShare = (used: Size, total: Size) =>
  `${used.unit === total.unit ? used.value : formatSize(used)} of ${formatSize(total)}`;

export function formatMemory(bytes: number): string {
  return `${wholeNumber.format(bytes / 1024 ** 3)} GB`;
}

const memorySize = (bytes: number): Size => ({
  value: oneDecimal.format(bytes / 1024 ** 3),
  unit: "GB",
});

function diskSize(bytes: number): Size {
  const terabytes = bytes / 1000 ** 4;

  return terabytes >= 1
    ? { value: oneDecimal.format(terabytes), unit: "TB" }
    : { value: wholeNumber.format(bytes / 1000 ** 3), unit: "GB" };
}

export const formatDiskSize = (bytes: number) => formatSize(diskSize(bytes));

const trademarks = /\((?:R|TM)\)/gi;
const clockSpeed = /\s+CPU\s+@\s+[\d.]+\s*GHz$/i;
const coreCountSuffix = /\s+(?:\d+-Core )?Processor$/i;
const repeatedSpaces = /\s{2,}/g;

export function shortProcessorName(model: string): string {
  return model
    .replace(trademarks, "")
    .replace(clockSpeed, "")
    .replace(coreCountSuffix, "")
    .replace(repeatedSpaces, " ")
    .trim();
}

export function describeProcessorCount(system: SystemInfo): string {
  const { cores } = system.cpu;
  const unit = system.hypervisor === null ? "core" : "vCPU";

  return plural(cores, unit);
}

export function describeReadingAmount(
  { usage, info: { system } }: Machine,
  metric: ReadingMetric,
): string | null {
  const disk = usage?.disk ?? null;
  const memoryUsedBytes = usage?.memoryUsedBytes ?? null;

  return {
    cpu: system && describeProcessorCount(system),
    memory:
      system && memoryUsedBytes !== null
        ? formatShare(memorySize(memoryUsedBytes), memorySize(system.memoryBytes))
        : null,
    disk: disk && formatShare(diskSize(diskUsedBytes(disk)), diskSize(disk.totalBytes)),
  }[metric];
}

export function freeSpace({ usage, info: { system } }: Machine, metric: "memory" | "disk") {
  if (metric === "memory") {
    const usedBytes = usage?.memoryUsedBytes ?? null;

    return system && usedBytes !== null
      ? {
          free: formatSize(memorySize(Math.max(0, system.memoryBytes - usedBytes))),
          purgeable: null,
        }
      : null;
  }

  const disk = usage?.disk ?? null;

  return (
    disk && {
      free: formatSize(diskSize(disk.totalBytes - diskUsedBytes(disk))),
      purgeable: disk.purgeableBytes > 0 ? formatSize(diskSize(disk.purgeableBytes)) : null,
    }
  );
}

export function formatLoad(load: number): string {
  return twoDecimals.format(load);
}
