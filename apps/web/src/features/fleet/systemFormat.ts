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
  readonly unit: "MB" | "GB" | "TB";
}

const formatSize = ({ value, unit }: Size) => `${value} ${unit}`;

const formatShare = (used: Size, total: Size) =>
  `${used.unit === total.unit ? used.value : formatSize(used)} of ${formatSize(total)}`;

function memorySize(bytes: number, gigabytes = oneDecimal): Size {
  return bytes < 1024 ** 3
    ? { value: wholeNumber.format(bytes / 1024 ** 2), unit: "MB" }
    : { value: gigabytes.format(bytes / 1024 ** 3), unit: "GB" };
}

export const formatMemory = (bytes: number) => formatSize(memorySize(bytes, wholeNumber));

function diskSize(bytes: number): Size {
  if (bytes < 1000 ** 3) {
    return { value: wholeNumber.format(bytes / 1000 ** 2), unit: "MB" };
  }

  return bytes < 1000 ** 4
    ? { value: wholeNumber.format(bytes / 1000 ** 3), unit: "GB" }
    : { value: oneDecimal.format(bytes / 1000 ** 4), unit: "TB" };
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
