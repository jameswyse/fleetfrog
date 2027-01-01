import { DateTime, Schema } from "effect";

import { Amount } from "@fleetfrog/protocol/domain/count";
import { diskUsedBytes, isDiskPast, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import { DiskUseKind } from "@fleetfrog/protocol/domain/diskUse";

import type { DiskUse, LargeItem } from "@fleetfrog/protocol/domain/diskUse";

const smallestWorthNaming = 1e9;
const shareOfDiskGrowth = 0.25;
const changedWhileMeasuring = 1.1;

export const DiskGrowth = Schema.Struct({
  grew: Schema.TaggedUnion({
    Group: { kind: DiskUseKind },
    Item: { path: Schema.String },
  }),
  bytes: Amount,
  atLeast: Schema.Boolean,
  since: Schema.DateTimeUtc,
});
export type DiskGrowth = typeof DiskGrowth.Type;

type Growth = Omit<DiskGrowth, "since">;

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const areNested = (left: string, right: string) => isWithin(left, right) || isWithin(right, left);

export const isNearlyFull = ({ disk }: DiskUse) => isDiskPast(nearlyFullDisk.ends, disk);

function foundExistingCopies(previous: DiskUse, latest: DiskUse) {
  const known = new Set(previous.checkouts.map(({ path }) => path));

  return latest.checkouts.some(
    ({ path, changedAt }) =>
      !known.has(path) &&
      (changedAt === null || DateTime.isLessThan(changedAt, previous.measuredAt)),
  );
}

function groupGrowth(previous: DiskUse, latest: DiskUse): ReadonlyArray<Growth> {
  const before = new Map(previous.groups.map((group) => [group.kind, group]));
  const skipsCopies = foundExistingCopies(previous, latest);

  return latest.groups.flatMap(({ kind, bytes, incomplete }) => {
    const group = before.get(kind);
    const holdsCopies = kind === "repositories" || kind === "rebuildable";

    return group === undefined || group.incomplete || (holdsCopies && skipsCopies)
      ? []
      : [
          {
            grew: DiskGrowth.fields.grew.cases.Group.make({ kind }),
            bytes: Math.max(0, bytes - group.bytes),
            atLeast: incomplete,
          },
        ];
  });
}

function sizeBefore(previous: DiskUse, { path }: LargeItem) {
  const listed = previous.largeItems?.items ?? [];
  const same = listed.find((item) => item.path === path);

  if (same !== undefined) {
    return same.incomplete ? null : { bytes: same.bytes, exact: true };
  }

  const wasCountedElsewhere =
    previous.checkouts.some((checkout) => areNested(checkout.path, path)) ||
    listed.some((item) => item.kind !== "temporary" && areNested(item.path, path));

  const smallestListed = previous.largeItems?.completeAboveBytes;

  return wasCountedElsewhere || smallestListed === undefined
    ? null
    : { bytes: smallestListed, exact: false };
}

function itemGrowth(previous: DiskUse, latest: DiskUse): ReadonlyArray<Growth> {
  return (latest.largeItems?.items ?? []).flatMap((item) => {
    const before = sizeBefore(previous, item);

    return before === null
      ? []
      : [
          {
            grew: DiskGrowth.fields.grew.cases.Item.make({ path: item.path }),
            bytes: Math.max(0, item.bytes - before.bytes),
            atLeast: item.incomplete || !before.exact,
          },
        ];
  });
}

export function diskGrowth(previous: DiskUse, latest: DiskUse): DiskGrowth | null {
  const grown = diskUsedBytes(latest.disk) - diskUsedBytes(previous.disk);

  if (previous.disk.name !== latest.disk.name || grown <= 0) {
    return null;
  }

  const [largest] = [...groupGrowth(previous, latest), ...itemGrowth(previous, latest)]
    .filter(
      ({ bytes }) =>
        bytes >= Math.max(smallestWorthNaming, grown * shareOfDiskGrowth) &&
        bytes <= grown * changedWhileMeasuring,
    )
    .toSorted((left, right) => right.bytes - left.bytes);

  return largest === undefined ? null : { ...largest, since: previous.measuredAt };
}
