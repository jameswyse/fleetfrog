import { plural } from "#/ui/plural.ts";
import { diskLabel, diskUsedBytes, shownDisk } from "@fleetfrog/protocol/domain/disk";

import type { Disk, ShownDisk } from "@fleetfrog/protocol/domain/disk";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SystemInfo } from "@fleetfrog/protocol/domain/machine";

import type { DiskTrend } from "./diskTrend.ts";
import type { ReadingMetric } from "./readingSeries.ts";

const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

const exactlyOneDecimal = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

const twoDecimals = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

const celsius = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "celsius",
  maximumFractionDigits: 0,
});

const fahrenheit = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "fahrenheit",
  maximumFractionDigits: 0,
});

export const formatFahrenheit = (degrees: number) => fahrenheit.format(degrees * 1.8 + 32);
export const formatCelsius = (degrees: number) => celsius.format(degrees);

const speedUnits = [
  { unit: "GB/s", size: 1000 ** 3 },
  { unit: "MB/s", size: 1000 ** 2 },
  { unit: "KB/s", size: 1000 },
] as const;

export function formatSpeed(bytesPerSecond: number, unitFor = bytesPerSecond): string {
  const { unit, size } = speedUnits.find((candidate) => unitFor >= candidate.size) ?? speedUnits[2];
  const amount = bytesPerSecond / size;

  return `${(amount < 10 ? oneDecimal : wholeNumber).format(amount)} ${unit}`;
}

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

export const formatExactMemory = (bytes: number) => formatSize(memorySize(bytes));

function diskSize(bytes: number): Size {
  if (bytes < 1000 ** 3) {
    return { value: wholeNumber.format(bytes / 1000 ** 2), unit: "MB" };
  }

  return bytes < 1000 ** 4
    ? { value: wholeNumber.format(bytes / 1000 ** 3), unit: "GB" }
    : { value: oneDecimal.format(bytes / 1000 ** 4), unit: "TB" };
}

export const describeMemoryShare = (share: number, totalBytes: number) =>
  formatShare(memorySize(share * totalBytes), memorySize(totalBytes));

export const describeDiskShare = (share: number, totalBytes: number) =>
  formatShare(diskSize(share * totalBytes), diskSize(totalBytes));

export const formatDiskSize = (bytes: number) => formatSize(diskSize(bytes));

export const describeDiskAmount = (disk: Disk | ShownDisk) =>
  formatShare(diskSize(diskUsedBytes(disk)), diskSize(disk.totalBytes));

const trademarks = /\((?:R|TM)\)/gi;
const clockSpeed = /\s+CPU\s+@\s+[\d.]+\s*GHz$/i;
const coreCountSuffix = /\s+(?:\d+-Core )?Processor$/i;
const repeatedSpaces = /\s{2,}/g;
const boardRevision = /\s+Rev\s+[\d.]+$/;

export function shortProcessorName(model: string): string {
  return model
    .replace(trademarks, "")
    .replace(clockSpeed, "")
    .replace(coreCountSuffix, "")
    .replace(repeatedSpaces, " ")
    .trim();
}

export function shortHardwareName({ model, cpu }: Pick<SystemInfo, "model" | "cpu">): string {
  return model?.name.startsWith("Raspberry Pi")
    ? model.name.replace(boardRevision, "")
    : shortProcessorName(cpu.model);
}

export function compactHardwareName(
  name: string,
  { model, cpu }: Pick<SystemInfo, "model" | "cpu">,
) {
  const board = model?.name.replace(boardRevision, "");
  const processor = shortProcessorName(cpu.model);

  return board && !name.toLowerCase().includes(board.toLowerCase()) && board !== processor
    ? [board, processor].filter(Boolean).join(" · ")
    : processor;
}

export function describeProcessorCount(system: SystemInfo): string {
  const { cores } = system.cpu;
  const unit = system.hypervisor === null ? "core" : "vCPU";

  return plural(cores, unit);
}

const shownDiskOf = ({ usage, diskFigure }: Machine) => usage && shownDisk(usage.disks, diskFigure);

export function describeReadingAmount(machine: Machine, metric: ReadingMetric): string | null {
  const {
    usage,
    info: { system },
  } = machine;

  const disk = shownDiskOf(machine);
  const memoryUsedBytes = usage?.memoryUsedBytes ?? null;

  return {
    cpu: system && describeProcessorCount(system),
    memory:
      system && memoryUsedBytes !== null
        ? formatShare(
            memorySize(memoryUsedBytes, exactlyOneDecimal),
            memorySize(system.memoryBytes),
          )
        : null,
    disk:
      disk &&
      (disk.name === null
        ? describeDiskAmount(disk)
        : `${diskLabel({ name: disk.name })}, ${describeDiskAmount(disk)}`),
  }[metric];
}

export function freeMemory({ usage, info: { system } }: Machine): string | null {
  const usedBytes = usage?.memoryUsedBytes ?? null;

  return system && usedBytes !== null
    ? formatSize(memorySize(Math.max(0, system.memoryBytes - usedBytes), exactlyOneDecimal))
    : null;
}

export function freeSpace(disk: Disk) {
  return {
    free: formatDiskSize(disk.totalBytes - diskUsedBytes(disk)),
    purgeable: disk.purgeableBytes > 0 ? formatDiskSize(disk.purgeableBytes) : null,
  };
}

const longestInDays = 14;

export function describeDiskChange({ days, addedBytes }: DiskTrend) {
  const period = plural(days, "day");

  if (addedBytes === 0) {
    return `No real change in ${period}`;
  }

  const size = formatDiskSize(Math.abs(addedBytes));

  return addedBytes > 0 ? `${size} added in ${period}` : `${size} freed in ${period}`;
}

export function describeForecast(daysUntilFull: number) {
  const days = Math.ceil(daysUntilFull);

  const length =
    days <= longestInDays ? plural(days, "day") : plural(Math.round(daysUntilFull / 7), "week");

  return days <= 1
    ? "Full within a day at its usual rate"
    : `Full in about ${length} at its usual rate`;
}

export function formatLoad(load: number): string {
  return twoDecimals.format(load);
}
