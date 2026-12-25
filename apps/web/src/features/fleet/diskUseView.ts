import { DateTime } from "effect";

import { diskUsedBytes } from "@fleetfrog/protocol/domain/disk";

import type { CheckoutDiskUse, DiskUse, DiskUseKind } from "@fleetfrog/protocol/domain/diskUse";
import type { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const unchangedDays = 30;

export const diskUseLabels = {
  repositories: "Repositories",
  rebuildable: "Dependencies and build output",
  sessions: "Agent sessions",
  containers: "Containers",
  "package-caches": "Package caches",
  trash: "Trash",
  archive: "Archive",
} satisfies Record<DiskUseKind, string>;

const totalBytes = (sizes: ReadonlyArray<{ readonly bytes: number }>) =>
  sizes.reduce((total, { bytes }) => total + bytes, 0);

export function diskUseBreakdown({ disk, groups, sharesBlocks }: DiskUse) {
  const used = diskUsedBytes(disk);
  const measured = totalBytes(groups);

  return {
    used,
    groups: groups
      .filter(({ bytes, incomplete }) => bytes > 0 || incomplete)
      .toSorted((left, right) => right.bytes - left.bytes),
    otherBytes: Math.max(0, used - measured),
    countsSharedTwice: sharesBlocks || measured > used,
  };
}

export interface MeasuredCopy {
  readonly use: CheckoutDiskUse;
  readonly repository: Repository;
}

export function measuredCopies(
  { checkouts }: DiskUse,
  { repositories }: Fleet,
  machineId: MachineId,
): ReadonlyArray<MeasuredCopy> {
  const owners = new Map(
    repositories.flatMap((repository) =>
      repository.checkouts.flatMap((entry) =>
        entry.machineId === machineId ? [[entry.checkout.path, repository] as const] : [],
      ),
    ),
  );

  return checkouts
    .flatMap((use) => {
      const repository = owners.get(use.path);

      return repository === undefined ? [] : [{ use, repository }];
    })
    .toSorted((left, right) => right.use.bytes - left.use.bytes);
}

export function unchangedCopies(copies: ReadonlyArray<MeasuredCopy>, { measuredAt }: DiskUse) {
  const monthBefore = DateTime.subtract(measuredAt, { days: unchangedDays });

  return copies.filter(
    ({ use: { changedAt, incomplete } }) =>
      !incomplete && changedAt !== null && DateTime.isLessThan(changedAt, monthBefore),
  );
}

export const copiesBytes = (copies: ReadonlyArray<MeasuredCopy>) =>
  totalBytes(copies.map(({ use }) => use));
