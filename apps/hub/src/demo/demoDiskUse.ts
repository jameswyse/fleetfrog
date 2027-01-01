import { DateTime, Order } from "effect";

import { diskUsedBytes } from "@fleetfrog/protocol/domain/disk";

import { branchTip, digest, sampleUsage, treesOf } from "./demoWorld.ts";

import type {
  CheckoutDiskUse,
  DiskUse,
  DiskUseGroup,
  LargeItem,
} from "@fleetfrog/protocol/domain/diskUse";

import type { SimMachine } from "./demoWorld.ts";

const gibibyte = 1024 ** 3;

const largestFirst = Order.mapInput(
  Order.flip(Order.Number),
  ({ bytes }: { readonly bytes: number }) => bytes,
);

function chance(...parts: ReadonlyArray<string>) {
  return Number.parseInt(digest(...parts).slice(0, 8), 16) / 0xffffffff;
}

function group(
  kind: DiskUseGroup["kind"],
  parts: Readonly<Record<string, number>>,
  { incomplete = false }: { readonly incomplete?: boolean } = {},
): DiskUseGroup {
  const measured = Object.entries(parts)
    .map(([name, bytes]) => ({ name, bytes: Math.round(bytes) }))
    .filter(({ bytes }) => bytes > 0)
    .toSorted(largestFirst);

  return {
    kind,
    bytes: measured.reduce((total, { bytes }) => total + bytes, 0),
    incomplete,
    parts: measured,
  };
}

function largeItems({ spec }: SimMachine, share: number): ReadonlyArray<LargeItem> {
  const mac = spec.platform === "darwin";
  const { home } = spec;
  const temporary = mac ? "/private/var/folders/k2/8w4t6z0n1s/T" : "/var/tmp";

  return [
    { path: `${home}/old/irrigation/target`, kind: "rebuildable" as const, size: 1.6 },
    { path: `${home}/.ollama`, kind: "folder" as const, size: 1.1 },
    { path: `${temporary}/thumbnail-service`, kind: "temporary" as const, size: 0.7 },
    { path: `${home}/orchard-survey.zip`, kind: "folder" as const, size: 0.3 },
  ].map(({ path, kind, size }) => ({
    path,
    kind,
    bytes: Math.round(share * size),
    incomplete: false,
  }));
}

export function sampleDiskUse(machine: SimMachine, now: DateTime.Utc): DiskUse | null {
  const [disk] = sampleUsage(machine.spec, now).disks;

  if (disk === undefined) {
    return null;
  }

  const trees = machine.repositories.flatMap((repository) =>
    treesOf(repository).map((tree) => ({ repository, tree })),
  );

  const current = trees.filter(({ repository }) => repository.placement._tag === "Repositories");

  const checkouts = current.map(({ repository, tree }): CheckoutDiskUse => {
    const { hostname } = machine.spec;
    const isMain = tree === repository.main;
    const source = isMain ? repository.sizeBytes : repository.sizeBytes / 8;

    const rebuildableBytes = tree.cleared
      ? 0
      : Math.round(chance(hostname, tree.path) ** 3 * 14 * gibibyte);

    const busy = tree.changed.length + tree.untracked.length > 0;
    const daysAgo = Math.floor(chance(tree.path, hostname, "changed") ** 2 * 90);

    return {
      path: tree.path,
      cleanup: {
        ...(!isMain && { buildStamp: digest(tree.path) }),
        repositoryKey: repository.remote.key,
        folderId: digest(hostname, tree.path),
        branch: tree.head,
        commit: branchTip(repository, tree.head)?.sha ?? "",
      },
      rebuildableFolders: tree.cleared ? [] : [{ path: "node_modules", stamp: digest(tree.path) }],
      bytes: Math.round(source) + rebuildableBytes,
      rebuildableBytes,
      changedAt: DateTime.subtract(now, { days: busy ? 0 : daysAgo, hours: 2 }),
      incomplete: false,
    };
  });

  const total = (sizes: ReadonlyArray<number>) => sizes.reduce((sum, size) => sum + size, 0);
  const rebuildable = total(checkouts.map(({ rebuildableBytes }) => rebuildableBytes));
  const source = total(checkouts.map(({ bytes }) => bytes)) - rebuildable;
  const share = diskUsedBytes(disk) / 20;
  const mac = machine.spec.platform === "darwin";

  return {
    measuredAt: now,
    disk,
    sharesBlocks: false,
    groups: [
      group("repositories", { "Main copies": source * 0.8, Worktrees: source * 0.2 }),
      group("rebuildable", {
        node_modules: rebuildable * 0.62,
        target: rebuildable * 0.27,
        dist: rebuildable * 0.11,
      }),
      group("sessions", { Claude: share * 0.3, Codex: share * 0.2 }),
      group(
        "containers",
        { Images: share * 1.4, "Build cache": share * 0.8, Volumes: share * 0.3 },
        { incomplete: mac },
      ),
      group("package-caches", { pnpm: share * 0.7, Cargo: share * 0.3, Homebrew: share * 0.1 }),
      group("trash", {
        Trash: total(machine.trash.map(({ repository }) => repository.sizeBytes)),
      }),
      group("archive", {
        Archive: total(
          trees
            .filter(({ repository }) => repository.placement._tag === "Archive")
            .map(({ repository }) => repository.sizeBytes),
        ),
      }),
    ],
    checkouts: checkouts.toSorted(largestFirst),
    largeItems: { items: largeItems(machine, share), completeAboveBytes: 1e9 },
    ...(mac && { localSnapshots: 14 }),
  };
}
