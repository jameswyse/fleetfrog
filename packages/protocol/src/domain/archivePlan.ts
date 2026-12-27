import { archiveDestination, checkArchiveFolder, unarchiveDestination } from "./archiveFolder.ts";
import { expandHome, isWithin } from "./cloneDestination.ts";

import type { Checkout, LinkedWorktree } from "./checkout.ts";
import type { Machine } from "./fleet.ts";

interface FolderMove {
  readonly from: string;
  readonly to: string;
}

export type ArchivePlan =
  | {
      readonly _tag: "Ready";
      readonly destination: string;
      readonly worktrees: ReadonlyArray<FolderMove>;
    }
  | { readonly _tag: "NeedsFolder"; readonly problem: string | null }
  | { readonly _tag: "Blocked"; readonly reason: string };

export type UnarchivePlan =
  | { readonly _tag: "Ready"; readonly destination: string }
  | { readonly _tag: "Blocked"; readonly reason: string };

function roots(machine: Machine) {
  return machine.discoveryRoots.map(({ path }) => path);
}

const unusableFolderReason =
  "The Archive folder holds one of this machine's repository folders, so the agent ignores it";

const notFolderProblem = "Something other than a folder is at this path";

function archiveFolderUsable(machine: Machine) {
  return (
    machine.archiveFolder !== null &&
    checkArchiveFolder({
      folder: machine.archiveFolder,
      home: machine.info.homeDirectory,
      roots: roots(machine),
    })._tag === "Valid"
  );
}

export function linkedWorktrees(checkout: Checkout): ReadonlyArray<LinkedWorktree> {
  return checkout.status._tag === "Read"
    ? checkout.status.git.worktrees.filter(({ state }) => state !== "Missing")
    : [];
}

export function archivePlan(options: {
  readonly machine: Machine;
  readonly checkout: Checkout;
}): ArchivePlan {
  const { machine, checkout } = options;

  if (checkout.worktree._tag === "Linked") {
    return {
      _tag: "Blocked",
      reason: "It's a linked worktree. Archiving its main checkout takes it along",
    };
  }

  if (machine.archiveFolder === null) {
    return { _tag: "NeedsFolder", problem: null };
  }

  if (machine.archiveFolderStatus === "Unavailable") {
    return { _tag: "Blocked", reason: "The Archive folder is unavailable" };
  }

  if (machine.archiveFolderStatus === "NotFolder") {
    return { _tag: "NeedsFolder", problem: notFolderProblem };
  }

  if (!archiveFolderUsable(machine)) {
    return { _tag: "NeedsFolder", problem: unusableFolderReason };
  }

  const archive = expandHome(machine.archiveFolder, machine.info.homeDirectory);

  const destinationOf = (path: string) =>
    archiveDestination({
      path,
      archive,
      home: machine.info.homeDirectory,
      roots: roots(machine),
    });

  const destination = destinationOf(checkout.path);

  if (isWithin(destination, checkout.path)) {
    return {
      _tag: "Blocked",
      reason: "The Archive folder is inside this checkout",
    };
  }

  return {
    _tag: "Ready",
    destination,
    worktrees: linkedWorktrees(checkout)
      .filter(({ path, state }) => state === "Present" && !isWithin(path, checkout.path))
      .map(({ path }) => ({ from: path, to: destinationOf(path) })),
  };
}

export function unarchivePlan(options: {
  readonly machine: Machine;
  readonly checkout: Checkout;
}): UnarchivePlan {
  const { machine, checkout } = options;

  if (machine.archiveFolder === null) {
    return { _tag: "Blocked", reason: "The machine has no Archive folder set" };
  }

  if (!archiveFolderUsable(machine)) {
    return {
      _tag: "Blocked",
      reason: `${unusableFolderReason}. Change it in the machine's settings`,
    };
  }

  const destination = unarchiveDestination({
    path: checkout.path,
    originalPath: checkout.placement._tag === "Archive" ? checkout.placement.originalPath : null,
    archive: expandHome(machine.archiveFolder, machine.info.homeDirectory),
    home: machine.info.homeDirectory,
    roots: roots(machine),
  });

  if (
    destination &&
    machine.discoveryRoots.some(
      ({ path, status }) =>
        status === "Unavailable" &&
        isWithin(destination, expandHome(path, machine.info.homeDirectory)),
    )
  ) {
    return { _tag: "Blocked", reason: "The destination folder is unavailable" };
  }

  return destination === null
    ? {
        _tag: "Blocked",
        reason:
          "The machine has no repository folders to move it back into. Add one in the machine's settings",
      }
    : { _tag: "Ready", destination };
}
