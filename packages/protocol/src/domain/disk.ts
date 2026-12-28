import { Schema } from "effect";

import { Amount } from "./count.ts";
import { ReportedText } from "./reported.ts";

export const FilesystemDisk = Schema.Struct({
  name: ReportedText,
  holdsHome: Schema.Boolean,
  totalBytes: Amount,
  freeBytes: Amount,
  purgeableBytes: Amount,
});

export const Disk = Schema.Struct({
  ...FilesystemDisk.fields,
  thinPool: Schema.optionalKey(ReportedText),
});
export type Disk = typeof Disk.Type;

export const DiskFigure = Schema.TaggedUnion({
  AllDisks: {},
  FullestDisk: {},
  OneDisk: { name: Schema.String },
});
export type DiskFigure = typeof DiskFigure.Type;

type DiskSpace = Pick<Disk, "totalBytes" | "freeBytes" | "purgeableBytes">;

export interface ShownDisk extends DiskSpace {
  readonly name: string | null;
}

export function diskUsedBytes({ totalBytes, freeBytes, purgeableBytes }: DiskSpace) {
  return Math.max(0, totalBytes - freeBytes - purgeableBytes);
}

export function diskShare(disk: DiskSpace) {
  return disk.totalBytes === 0 ? null : Math.min(1, diskUsedBytes(disk) / disk.totalBytes);
}

interface DiskLimits {
  readonly share: number;
  readonly availableBytes: number;
  readonly shareOfAnyDisk: number;
}

export const nearlyFullDisk = {
  starts: { share: 0.9, availableBytes: 100e9, shareOfAnyDisk: 0.97 },
  ends: { share: 0.88, availableBytes: 120e9, shareOfAnyDisk: 0.95 },
} as const satisfies Record<string, DiskLimits>;

export function isDiskPast(limits: DiskLimits, disk: DiskSpace) {
  const share = diskShare(disk) ?? 0;

  return (
    share >= limits.shareOfAnyDisk ||
    (share >= limits.share && disk.totalBytes - diskUsedBytes(disk) < limits.availableBytes)
  );
}

export const diskLabel = ({ name }: Pick<Disk, "name">) => (name === "/" ? "Root" : name);

export function disksForTotal(disks: ReadonlyArray<Disk>) {
  return disks.filter(
    (disk) => disk.thinPool === undefined || !disks.some((pool) => pool.name === disk.thinPool),
  );
}

function allTogether(disks: ReadonlyArray<Disk>): ShownDisk {
  const counted = disksForTotal(disks);

  const sum = (field: keyof DiskSpace) => counted.reduce((total, disk) => total + disk[field], 0);

  return {
    name: null,
    totalBytes: sum("totalBytes"),
    freeBytes: sum("freeBytes"),
    purgeableBytes: sum("purgeableBytes"),
  };
}

export function shownDisk(disks: ReadonlyArray<Disk>, figure: DiskFigure): ShownDisk | null {
  const [first, ...others] = disks;

  if (first === undefined) {
    return null;
  }

  if (others.length === 0) {
    return allTogether(disks);
  }

  return DiskFigure.match(figure, {
    AllDisks: () => allTogether(disks),
    FullestDisk: () =>
      others.reduce(
        (fullest, disk) => ((diskShare(disk) ?? 0) > (diskShare(fullest) ?? 0) ? disk : fullest),
        first,
      ),
    OneDisk: ({ name }) => disks.find((disk) => disk.name === name) ?? allTogether(disks),
  });
}
