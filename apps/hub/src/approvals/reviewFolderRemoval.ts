import { Schema, Struct } from "effect";

import { homeRelative } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { maximumReportedItems } from "@fleetfrog/protocol/domain/reported";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { findInspected, outdatedAgent } from "../client/checkoutInspections.ts";
import { location } from "../client/gitActions.ts";
import { revisionOf } from "../client/settingActions.ts";
import { removalProblem } from "../client/tidyPages.ts";
import { showUnseen } from "./untrustedText.ts";

import type {
  ApprovalFindings,
  FoundItems,
  FoundKind,
} from "@fleetfrog/protocol/dashboard/approvals";
import type { TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type {
  Inspection,
  InspectionResult,
  WorktreeInspection,
} from "@fleetfrog/protocol/domain/trash";

import type { HeldInspection, InspectableCopy } from "../client/checkoutInspections.ts";
import type { FolderCheck } from "./approvalInspections.ts";

const mostCaches = 100;

export const FolderRemoval = Schema.Struct({
  machineId: MachineId,
  path: Schema.String,
  clonePath: Schema.String,
  repositoryKey: RepositoryKey,
  pairedAt: Schema.DateTimeUtcFromMillis,
  fingerprint: Schema.String,
  cacheDeletionFingerprint: Schema.optionalKey(Schema.String),
  changes: Schema.optionalKey(Schema.Literals(["Stash", "Discard"])),
});
type FolderRemoval = typeof FolderRemoval.Type;

const encodeRemoval = Schema.encodeSync(FolderRemoval);

type Item = Omit<FoundItems["items"][number], "isNew">;
type Group = Omit<FoundItems, "items"> & { readonly items: ReadonlyArray<Item> };

const seenAs = (kind: FoundKind, name: string) => `${kind} ${name}`;

function group(
  kind: FoundKind,
  items: ReadonlyArray<Item>,
  total: number = items.length,
): ReadonlyArray<Group> {
  return total === 0 ? [] : [{ kind, items, total }];
}

const named = (kind: FoundKind, found?: { items: ReadonlyArray<string>; total: number }) =>
  found
    ? group(
        kind,
        found.items.map((name) => ({ name })),
        found.total,
      )
    : [];

const sized = (paths: Inspection["caches"]) =>
  paths.map(({ path: name, sizeBytes }) => ({ name, sizeBytes }));

const ignoredIn = ({ ignored }: Inspection | WorktreeInspection) =>
  group("IgnoredFile", sized(ignored.items), ignored.total);

const lostWithCopy = (inspection: Inspection) => [
  ...group("UnpushedBranch", inspection.unpushedBranches),
  ...named("CommitOnNoBranch", inspection.names?.commitsOnNoBranch),
  ...named("ChangedFile", inspection.names?.changed),
  ...named("NewFile", inspection.names?.untracked),
  ...ignoredIn(inspection),
  ...named("Stash", inspection.names?.stashes),
  ...named("UnpushedTag", inspection.names?.unpushedTags),
  ...named("TrashedBranch", inspection.names?.deletedBranches),
  ...named("TrashedStash", inspection.names?.droppedStashes),
];

const changesIn = ({ names }: WorktreeInspection) => [
  ...named("ChangedFile", names?.changed),
  ...named("NewFile", names?.untracked),
];

function cachesIn({ caches }: Inspection | WorktreeInspection, limit = mostCaches) {
  const largest = caches.toSorted((left, right) => right.sizeBytes - left.sizeBytes);
  const [found] = group("Cache", sized(largest.slice(0, limit)), caches.length);

  return found ?? null;
}

function shown({ kind, items, total }: Group, seen?: ReadonlySet<string>) {
  return {
    kind,
    total,
    items: items
      .map(({ name, ...item }) => ({
        ...item,
        name: showUnseen(name),
        isNew: seen !== undefined && !seen.has(seenAs(kind, name)),
      }))
      .toSorted((left, right) => Number(right.isNew) - Number(left.isNew)),
  } satisfies FoundItems;
}

export function deletionProblem({ names, deletionProblem: problem, linkedWorktrees }: Inspection) {
  if (linkedWorktrees > 0) {
    return "Remove its linked worktrees first. Deleting the copy would delete them too, without checking what they hold.";
  }

  return problem ?? (names === undefined ? outdatedAgent : null);
}

function folderTitle(
  fleet: Fleet,
  action: "DeleteCopy" | "Trash" | "RemoveWorktree",
  { machineId, path, repositoryKey }: Pick<FolderRemoval, "machineId" | "path" | "repositoryKey">,
) {
  const machine = fleet.machines.find(({ id }) => id === machineId);

  const repository = [...fleet.repositories, ...fleet.archive].find(
    ({ key }) => key === repositoryKey,
  );

  return {
    title: (action !== "RemoveWorktree" && repository?.label) || (path.split("/").at(-1) ?? path),
    machine: machine && machineLabel(machine),
  };
}

export function removalRequest(
  fleet: Fleet,
  action: "DeleteCopy" | "Trash" | "RemoveWorktree",
  { copy: { machineId, path }, clonePath, repositoryKey, pairedAt }: HeldInspection,
  inspection: Inspection | WorktreeInspection,
  changes?: FolderRemoval["changes"],
) {
  const groups =
    "sizeBytes" in inspection
      ? action === "Trash"
        ? group("Cache", sized(inspection.caches))
        : lostWithCopy(inspection)
      : [...changesIn(inspection), ...ignoredIn(inspection)];

  const { title, machine } = folderTitle(fleet, action, { machineId, path, repositoryKey });

  return {
    target: location(machineId, path),
    name: title,
    ...(machine !== undefined && { machine }),
    input: encodeRemoval(
      FolderRemoval.make({
        machineId,
        path,
        clonePath,
        repositoryKey,
        pairedAt,
        fingerprint: inspection.fingerprint,
        ...(action === "Trash" &&
          "cacheDeletionFingerprint" in inspection && {
            cacheDeletionFingerprint: inspection.cacheDeletionFingerprint,
          }),
        ...(changes && { changes }),
      }),
    ),
    seen: groups.flatMap(({ kind, items }) => items.map(({ name }) => seenAs(kind, name))),
    revision: inspection.fingerprint,
  };
}

function scannedFacts(git: GitStatus | null) {
  if (git === null) {
    return null;
  }

  const { head, operation, lastCommit, changed, untracked, stashes, worktrees } = git;

  return [
    head._tag === "Detached" ? null : head.name,
    operation,
    lastCommit?.sha,
    changed,
    untracked,
    stashes,
    git.branches.items.map(({ name, tip }) => [name, tip?.sha]),
    git.deletedBranches.items.map(Struct.pick(["ref"])),
    git.droppedStashes.items.map(Struct.pick(["ref"])),
    worktrees,
  ];
}

const folderCheck = (removal: FolderRemoval, copy: InspectableCopy): FolderCheck => ({
  scan: revisionOf("scan", [encodeRemoval(removal), scannedFacts(copy.git)]),
  selection: copy.selection,
});

const findCopy = (fleet: Fleet, { machineId, path, ...removal }: FolderRemoval) =>
  findInspected(fleet, { ...removal, copy: { machineId, path } });

export function removalCheck(fleet: Fleet, removal: FolderRemoval) {
  const copy = findCopy(fleet, removal);

  return copy && copy.current.blocked === null ? folderCheck(removal, copy) : null;
}

export function findFolderRemoval(
  fleet: Fleet,
  action: "DeleteCopy" | "Trash" | "RemoveWorktree",
  removal: FolderRemoval,
  latest: (scan: string) => {
    readonly result: InspectionResult | null;
    readonly checking: boolean;
  },
) {
  const { machineId, path, repositoryKey, clonePath, changes } = removal;
  const copy = findCopy(fleet, removal);
  const machine = fleet.machines.find(({ id }) => id === machineId);

  const nothing = {
    ...folderTitle(fleet, action, removal),
    facts: null,
    runs: [],
    describe: () => null,
  };

  if (!copy || !machine) {
    return { ...nothing, problem: "FleetFrog can't find this folder any more." };
  }

  const { current } = copy;
  const { result, checking } = latest(folderCheck(removal, copy).scan);

  if (current.blocked !== null) {
    return { ...nothing, problem: current.blocked };
  }

  if (result === null) {
    return { ...nothing, checking, problem: "FleetFrog hasn't checked this folder yet." };
  }

  if (result._tag === "Failed") {
    return {
      ...nothing,
      checking,
      problem: `FleetFrog couldn't check this folder. ${result.message} Reload this page to try again.`,
    };
  }

  const { inspection } = result;

  const where = {
    machineId,
    machine: showUnseen(current.machine),
    repositoryKey,
    path: showUnseen(homeRelative(path, machine.info.homeDirectory) ?? path),
    changedSinceAsked:
      inspection.fingerprint !== removal.fingerprint ||
      (removal.cacheDeletionFingerprint !== undefined &&
        result._tag === "Inspected" &&
        result.inspection.cacheDeletionFingerprint !== removal.cacheDeletionFingerprint),
  };

  const clones = result._tag === "Inspected" ? result.inspection.borrowingClones : undefined;

  const borrowing = clones && {
    borrowingClones: {
      total: clones.total,
      items: clones.items.map((clone) =>
        showUnseen(homeRelative(clone, machine.info.homeDirectory) ?? clone),
      ),
    },
  };

  const caches = cachesIn(inspection, action === "Trash" ? maximumReportedItems : mostCaches);

  if (result._tag === "Inspected" && action === "Trash") {
    if (!caches) {
      return { ...nothing, problem: "There are no longer any caches to delete." };
    }

    if (caches.total === maximumReportedItems) {
      return {
        ...nothing,
        problem:
          "The list of cache folders may be incomplete. Move the copy to the Trash with its caches instead.",
      };
    }

    const { fingerprint, cacheDeletionFingerprint, linkedWorktrees } = result.inspection;

    if (!cacheDeletionFingerprint?.startsWith("caches:")) {
      return {
        ...nothing,
        problem: "Update the machine's agent and inspect the copy again before deleting caches.",
      };
    }

    const { emptyTrashDays } = fleet.automation;

    return {
      ...nothing,
      facts: [
        where,
        fingerprint,
        cacheDeletionFingerprint,
        caches,
        linkedWorktrees,
        emptyTrashDays,
        clones,
      ],
      checking,
      problem: null,
      runs: [
        {
          machineId,
          request: {
            _tag: "Trash",
            path,
            fingerprint: cacheDeletionFingerprint,
            removeCaches: true,
          },
        },
      ] satisfies ReadonlyArray<TargetedRun>,
      describe: (seen: ReadonlySet<string>): ApprovalFindings => ({
        _tag: "Trash",
        ...where,
        caches: shown(caches, seen),
        ...borrowing,
        linkedWorktrees,
        emptyTrashDays,
      }),
    };
  }

  if (result._tag === "Inspected" && action === "DeleteCopy") {
    const { fingerprint } = result.inspection;

    return {
      ...nothing,
      facts: [where, fingerprint, clones],
      checking,
      problem: deletionProblem(result.inspection),
      runs: [
        {
          machineId,
          request: { _tag: "Delete", path, fingerprint, discardUniqueWork: true },
        },
      ] satisfies ReadonlyArray<TargetedRun>,
      describe: (seen: ReadonlySet<string>): ApprovalFindings => ({
        _tag: "DeleteCopy",
        ...where,
        ...borrowing,
        ...Struct.pick(result.inspection, [
          "sizeBytes",
          "remote",
          "submodules",
          "brokenWorktrees",
          "operation",
        ]),
        unpushedCommits: result.inspection.names?.commits ?? result.inspection.unpushedCommits,
        lost: lostWithCopy(result.inspection).map((found) => shown(found, seen)),
        caches: caches && shown(caches),
      }),
    };
  }

  if (result._tag === "WorktreeInspected" && action === "RemoveWorktree") {
    const { fingerprint, branch, locked, missing, unreachableCommits } = result.inspection;
    const discardChanges = changes === "Discard";

    return {
      ...nothing,
      facts: [where, fingerprint, discardChanges],
      checking,
      problem: removalProblem(copy, result.inspection),
      runs: [
        {
          machineId,
          request: {
            _tag: "RemoveWorktree",
            path: clonePath,
            worktree: path,
            fingerprint,
            discardChanges,
            deleteBranch: null,
          },
        },
      ] satisfies ReadonlyArray<TargetedRun>,
      describe: (seen: ReadonlySet<string>): ApprovalFindings => ({
        _tag: "RemoveWorktree",
        ...where,
        branch: branch && showUnseen(branch),
        changes: changesIn(result.inspection).map((found) => shown(found, seen)),
        changesGoTo: discardChanges ? "Trash" : "Stash",
        lost: ignoredIn(result.inspection).map((found) => shown(found, seen)),
        caches: caches && shown(caches),
        detachedCommits: unreachableCommits,
        locked: locked && showUnseen(locked),
        missing,
      }),
    };
  }

  return { ...nothing, checking, problem: "This folder isn't what it was. Ask for it again." };
}
