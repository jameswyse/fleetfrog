import { DateTime, Schema } from "effect";

import { Amount } from "@fleetfrog/protocol/domain/count";
import { diskUsedBytes, isDiskPast, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import { DiskUseKind } from "@fleetfrog/protocol/domain/diskUse";

import type { DiskUse, DiskUseGroup, LargeItem } from "@fleetfrog/protocol/domain/diskUse";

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
  measuredAt: Schema.DateTimeUtc,
});
export type DiskGrowth = typeof DiskGrowth.Type;

type Growth = Omit<DiskGrowth, "since" | "measuredAt">;

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const areNested = (left: string, right: string) => isWithin(left, right) || isWithin(right, left);

export const isNearlyFull = ({ disk }: DiskUse) => isDiskPast(nearlyFullDisk.ends, disk);

function foundExistingCopies(previous: DiskUse, latest: DiskUse) {
  const known = new Set(previous.checkouts.map(({ path }) => path));

  return latest.checkouts.some(
    ({ path, changedAt }) =>
      !known.has(path) &&
      (changedAt === null ||
        DateTime.isLessThan(changedAt, previous.measuredAt) ||
        previous.largeItems?.items.some((item) => areNested(item.path, path))),
  );
}

function comparedBytes(before: DiskUseGroup | undefined, after: DiskUseGroup) {
  const { kind, parts } = after;

  if (before === undefined) {
    return null;
  }

  if (!before.incomplete) {
    return before.bytes > 0 || kind === "containers"
      ? { before: before.bytes, after: after.bytes }
      : null;
  }

  const earlier = new Set(before.parts.map(({ name }) => name));
  const readTwice = parts.filter(({ name }) => earlier.has(name));

  return kind === "containers" && readTwice.length > 0
    ? {
        before: before.bytes,
        after: readTwice.reduce((total, { bytes }) => total + bytes, 0),
      }
    : null;
}

function groupGrowth(previous: DiskUse, latest: DiskUse) {
  const earlier = new Map(previous.groups.map((group) => [group.kind, group]));
  const skipsCopies = foundExistingCopies(previous, latest);

  return latest.groups.map((group) => {
    const { kind, bytes, incomplete } = group;
    const before = earlier.get(kind);
    const holdsCopies = kind === "repositories" || kind === "rebuildable";
    const compared = holdsCopies && skipsCopies ? null : comparedBytes(before, group);
    const sizes = compared ?? { before: before?.bytes ?? 0, after: bytes };

    return {
      comparable: compared !== null,
      growth: {
        grew: DiskGrowth.fields.grew.cases.Group.make({ kind }),
        bytes: Math.max(0, sizes.after - sizes.before),
        atLeast: incomplete && before?.incomplete === false,
      },
    };
  });
}

const containerBytes = ({ groups }: DiskUse) =>
  groups.find(({ kind }) => kind === "containers")?.bytes ?? 0;

function sizeBefore(previous: DiskUse, latest: DiskUse, { path }: LargeItem) {
  const listed = previous.largeItems?.items ?? [];
  const same = listed.find((item) => item.path === path);

  if (same !== undefined) {
    return same.incomplete ? null : { bytes: same.bytes, exact: true };
  }

  const mayBeContainerStorage = containerBytes(previous) > 0 && containerBytes(latest) === 0;
  const outer = listed.filter((item) => isWithin(path, item.path));

  const wasCountedElsewhere =
    mayBeContainerStorage ||
    outer.some(({ incomplete }) => incomplete) ||
    listed.some((item) => isWithin(item.path, path)) ||
    previous.checkouts.some((checkout) => areNested(checkout.path, path));

  const smallestListed = previous.largeItems?.completeAboveBytes;

  return wasCountedElsewhere || smallestListed === undefined
    ? null
    : { bytes: Math.max(smallestListed, ...outer.map(({ bytes }) => bytes)), exact: false };
}

function itemGrowth(previous: DiskUse, latest: DiskUse): ReadonlyArray<Growth> {
  return (latest.largeItems?.items ?? []).flatMap((item) => {
    const before = sizeBefore(previous, latest, item);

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

  const isWorthNaming = ({ bytes }: Growth) =>
    bytes >= Math.max(smallestWorthNaming, grown * shareOfDiskGrowth);

  const groups = groupGrowth(previous, latest);

  const [largest] = [
    ...groups.flatMap(({ comparable, growth }) => (comparable ? [growth] : [])),
    ...itemGrowth(previous, latest),
  ]
    .filter(isWorthNaming)
    .toSorted((left, right) => right.bytes - left.bytes);

  const mayHaveGrownMore = groups.some(
    ({ comparable, growth }) => !comparable && growth.bytes > (largest?.bytes ?? 0),
  );

  return largest === undefined || mayHaveGrownMore || largest.bytes > grown * changedWhileMeasuring
    ? null
    : { ...largest, since: previous.measuredAt, measuredAt: latest.measuredAt };
}
