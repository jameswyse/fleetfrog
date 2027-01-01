import {
  Array as Arr,
  Cache,
  Deferred,
  Duration,
  Effect,
  Equal,
  Option,
  Order,
  Schema,
  Struct,
} from "effect";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { BranchAtCommit, TrashTarget, type ActionRequest } from "@fleetfrog/protocol/domain/action";
import { maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { archiveCopies } from "@fleetfrog/protocol/domain/archiveCopies";
import {
  archivePlan,
  linkedWorktrees,
  unarchivePlan,
} from "@fleetfrog/protocol/domain/archivePlan";
import { trashKeptUntil } from "@fleetfrog/protocol/domain/automation";
import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { checkCloneDestination, expandHome } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { trashEntries, type TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

import { archiveDeletionRequest } from "../approvals/reviewArchiveDeletion.ts";
import {
  deletionProblem,
  FolderRemoval,
  removalRequest,
} from "../approvals/reviewFolderRemoval.ts";
import { trashDeletionRequest } from "../approvals/reviewTrash.ts";
import {
  findInspected,
  namesInspected,
  summariseInspection,
  type checkoutInspections,
  type HeldInspection,
} from "./checkoutInspections.ts";
import { itemKey, machineProblem, pageOf } from "./cleanupPage.ts";
import { blockedAction, changed, location, matchesReview, unavailable } from "./gitActions.ts";
import {
  branchesPage,
  branchKey,
  removalNeedsApproval,
  stashesPage,
  stashKey,
  worktreePage,
} from "./tidyPages.ts";

import type { BatchRequest, TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SharedArchivePage, SharedRecord } from "@fleetfrog/protocol/domain/sharedArchive";
import type { Inspection, InspectionResult } from "@fleetfrog/protocol/domain/trash";

import type { InspectionRequests } from "../agents/inspectionRequests.ts";
import type { inspectSharedArchive } from "../agents/sharedArchives.ts";
import type { Grant } from "../approvals/approvalRequests.ts";
import type { Identities, Reviewed } from "./gitActions.ts";

const inCopy = { machineId: MachineId, path: Schema.NonEmptyString };

const Copies = Schema.Struct({
  target: Schema.NonEmptyString,
  copies: Schema.NonEmptyArray(Schema.Struct(inCopy)).check(Schema.isMaxLength(maximumBatchRuns)),
});

const inspectionId = Schema.NonEmptyString;
const Inspected = Schema.Struct({ inspectionId });

const asking = { reason: Schema.optionalKey(AskingReason) };

const trashItems = {
  target: Schema.NonEmptyString,
  items: Schema.NonEmptyArray(Schema.Struct({ machineId: MachineId, item: TrashTarget })).check(
    Schema.isMaxLength(maximumBatchRuns),
  ),
};

export const cleanupInputs = {
  ShareArchive: { input: Inspected },
  DeleteArchive: {
    input: Schema.Struct({
      target: MachineId,
      ids: Schema.NonEmptyArray(Schema.String.check(Schema.isUUID())).check(
        Schema.isMaxLength(maximumBatchRuns),
      ),
      ...asking,
    }),
  },
  RestoreArchive: {
    input: Schema.Struct({
      target: MachineId,
      id: Schema.NonEmptyString,
      path: Schema.optionalKey(Schema.NonEmptyString),
    }),
  },
  Archive: { input: Copies },
  Unarchive: { input: Copies },
  Trash: {
    input: Schema.Struct({
      inspectionId,
      removeCaches: Schema.optionalKey(Schema.Boolean),
      ...asking,
    }),
  },
  DeleteCopy: { input: Schema.Struct({ inspectionId, ...asking }) },
  DeleteBranches: {
    input: Schema.Struct({
      target: Schema.NonEmptyString,
      branches: Schema.NonEmptyArray(Schema.Struct({ ...inCopy, ...BranchAtCommit.fields })).check(
        Schema.isMaxLength(maximumBatchRuns),
      ),
    }),
  },
  DropStashes: {
    input: Schema.Struct({
      target: Schema.NonEmptyString,
      stashes: Schema.NonEmptyArray(Schema.Struct({ ...inCopy, sha: Schema.NonEmptyString })).check(
        Schema.isMaxLength(maximumBatchRuns),
      ),
    }),
  },
  RemoveWorktree: {
    input: Schema.Struct({ inspectionId, changes: FolderRemoval.fields.changes, ...asking }),
  },
  Restore: { input: Schema.Struct(trashItems) },
  EmptyTrash: { input: Schema.Struct({ ...trashItems, ...asking }) },
};

const CleanupAction = Schema.TaggedUnion(cleanupInputs);
type CleanupAction = typeof CleanupAction.Type;

export const isCleanupAction = Schema.is(CleanupAction);

export const cleanupAreas = {
  "share-archive": "ShareArchive",
  "delete-archive": "DeleteArchive",
  "restore-archive": "RestoreArchive",
  archive: "Archive",
  unarchive: "Unarchive",
  trash: "Trash",
  "delete-copy": "DeleteCopy",
  "delete-branches": "DeleteBranches",
  "drop-stashes": "DropStashes",
  "remove-worktree": "RemoveWorktree",
  restore: "Restore",
  "empty-trash": "EmptyTrash",
} as const;

export const isCleanupArea = Schema.is(Schema.Literals(Struct.keys(cleanupAreas)));
type CleanupArea = keyof typeof cleanupAreas;

const invalid = (reason: string) => new InvalidAction({ reason });

function runKeys(machineId: MachineId, request: ActionRequest) {
  if (request._tag === "RestoreArchive" || request._tag === "DeleteArchive") {
    return [request.record.id];
  }

  if (request._tag === "Restore" || request._tag === "Purge") {
    return [itemKey(machineId, request.target)];
  }

  if (request._tag === "DeleteBranches") {
    return request.branches.map((branch) => branchKey(machineId, request.path, branch));
  }

  if (request._tag === "DropStashes") {
    return request.stashes.map((stash) => stashKey(machineId, request.path, stash));
  }

  if (request._tag === "RemoveWorktree") {
    return [location(machineId, request.worktree)];
  }

  return ["path" in request ? location(machineId, request.path) : machineId];
}

function perCopy<Item extends { readonly machineId: MachineId; readonly path: string }>(
  items: Arr.NonEmptyReadonlyArray<Item>,
) {
  const copy = ({ machineId, path }: Item) => location(machineId, path);

  return Arr.groupWith(
    Arr.sortWith(items, copy, Order.String),
    (left, right) => copy(left) === copy(right),
  );
}

function localWork({ status, github }: Checkout) {
  if (status._tag === "Failed") {
    return null;
  }

  const { head, changed: changes, untracked, stashes, branches } = status.git;

  return {
    head,
    changedFiles: changes.total,
    untrackedFiles: untracked.total,
    stashes: { total: stashes.total, messages: stashes.items.map(({ message }) => message) },
    unpushedBranches: branches.items.flatMap(({ name, tip }) => {
      const standing = tip && branchStanding({ name, tip }, github?.mergedPullRequests ?? []);

      return standing?._tag === "LocalOnly" ? [{ name, commits: standing.commits }] : [];
    }),
  };
}

const placeHelp = {
  Archive:
    "Give the machineId and path of each copy. Its whole folder moves to movesTo, with its changes, stashes and ignored files, and so do the listed worktrees. FleetFrog adds a number if something is already there. Unarchive puts it back. Programs using the folder can break. localWork and worktrees are from the last scan, and null if it failed. For ignored files, inspect the copy first.",
  Unarchive:
    "Give the machineId and path of each copy. Its whole folder moves back to movesTo, with the worktrees archived with it. FleetFrog adds a number if something is already there.",
};

function placeFor(action: "Archive" | "Unarchive", machine: Machine, checkout: Checkout) {
  if (action === "Unarchive") {
    const plan = unarchivePlan({ machine, checkout });

    return plan._tag === "Ready"
      ? { movesTo: plan.destination, problem: null }
      : { movesTo: null, problem: `${plan.reason}.` };
  }

  const plan = archivePlan({ machine, checkout });

  if (plan._tag === "Ready") {
    return {
      movesTo: plan.destination,
      worktrees: checkout.status._tag === "Read" ? plan.worktrees : null,
      problem: null,
    };
  }

  return {
    movesTo: null,
    problem:
      plan._tag === "Blocked"
        ? `${plan.reason}.`
        : `${plan.problem ?? "This machine has no Archive folder"}. Set one in the machines area or the dashboard first.`,
  };
}

function placePage(fleet: Fleet, action: "Archive" | "Unarchive", target: string) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));
  const repositories = action === "Archive" ? fleet.repositories : fleet.archive;

  const entries = repositories.flatMap(({ key: repositoryKey, checkouts }) =>
    checkouts.flatMap(({ machineId, checkout }) => {
      const machine = machines.get(machineId);

      if (
        !machine ||
        checkout.worktree._tag === "Linked" ||
        (target !== "all" && target !== repositoryKey && target !== machineId)
      ) {
        return [];
      }

      const { path, originUrl } = checkout;
      const { problem, ...place } = placeFor(action, machine, checkout);

      const current = {
        machineId,
        machine: machineLabel(machine),
        path,
        repositoryKey,
        blocked: checkout.unavailable ? unavailable : (machineProblem(machine) ?? problem),
        ...place,
        localWork: localWork(checkout),
      };

      return [
        {
          key: location(machineId, path),
          current,
          identity: [current, machine.pairedAt, originUrl],
        },
      ];
    }),
  );

  return pageOf(action, target, placeHelp[action], entries);
}

function describeEntry({ item }: TrashEntry) {
  if (item._tag === "Branch") {
    const { name, sha, subject } = item.branch;

    return { name, commit: sha, subject };
  }

  if (item._tag === "Stash") {
    return { name: item.stash.message, commit: item.stash.sha };
  }

  const { originalPath, branch, sizeBytes, worktrees } = item.checkout;

  return {
    name: originalPath,
    branch,
    sizeBytes,
    worktrees: worktrees.map((tree) => tree.originalPath),
  };
}

const trashHelp = {
  Restore:
    "Give the machineId and item of each one. A copy goes back to its original path with its worktrees, a branch to its repo and a stash to its stash list. FleetFrog picks another name if the old one is taken. It deletes a copy for good after keptUntil. An item without a date stays until someone empties the Trash.",
  Purge:
    "Give the machineId and item of each one to ask your person to delete them for good. They see each one on a page and approve it there, and nothing can be put back afterwards. Only the items you give are deleted, so something trashed later stays. FleetFrog can't see inside a copy in the Trash, so tell your person what you know about it. A copy's worktrees go with it. Give a short reason for them to read, without secrets.",
};

function trashItemsPage(fleet: Fleet, action: keyof typeof trashHelp, target: string) {
  const entries = trashEntries(fleet)
    .filter(
      ({ machine, repositoryKey }) =>
        target === "all" || target === machine.id || target === repositoryKey,
    )
    .map((entry) => {
      const { machine, repositoryKey, target: item, deletedAt } = entry;

      const keptUntil =
        entry.item._tag === "Checkout"
          ? trashKeptUntil(entry.item.checkout, machine, fleet.automation)
          : null;

      const current = {
        machineId: machine.id,
        machine: machineLabel(machine),
        repositoryKey,
        item,
        ...describeEntry(entry),
        trashedAt: deletedAt.toJSON(),
        keptUntil: keptUntil?.toJSON() ?? null,
        blocked: machineProblem(machine, action),
      };

      return { key: itemKey(machine.id, item), current, identity: [current, machine.pairedAt] };
    });

  return pageOf(action, target, trashHelp[action], entries);
}

const trashDeadline = ({ automation: { emptyTrashDays } }: Fleet) =>
  emptyTrashDays === null
    ? "It stays there until someone empties the Trash."
    : `FleetFrog deletes it for good after ${emptyTrashDays} days there.`;

const replaced = "The copy at this path isn't the one you inspected any more. Inspect it again.";

const noStashes = { total: 0, items: [] };

const longestCloneLookup = Duration.seconds(5);
const lookupsPerMachine = 8;

const clonesUnchecked =
  " Some machines didn't say in time which clones borrow Git history from their copies. Inspect a copy to find out before you archive it.";

const scanDisagrees =
  "The last scan and this inspection found different stashes or linked worktrees, so they can't all be named. Rescan the machine, then inspect the copy again.";

const clonesHelp = (borrowingClones: Inspection["borrowingClones"], until: string) =>
  borrowingClones
    ? ` The borrowingClones get Git history from the copy, and break ${until}. Tell your person about them first. To keep them working, do this before the copy moves: finish any merge, rebase, cherry-pick or revert in them, then run git repack -a in every one, without -d, which can lose commits. Once every repack succeeds, delete their .git/objects/info/alternates files.`
    : "";

function trashPage(
  fleet: Fleet,
  { id, copy, repositoryKey, pairedAt }: HeldInspection,
  inspection: Inspection,
) {
  const { machineId, path } = copy;
  const machine = fleet.machines.find((candidate) => candidate.id === machineId);

  const checkout = [...fleet.repositories, ...fleet.archive]
    .filter(({ key }) => key === repositoryKey)
    .flatMap(({ checkouts }) => checkouts)
    .find((entry) => entry.machineId === machineId && entry.checkout.path === path)?.checkout;

  if (!machine || !checkout || !Equal.equals(machine.pairedAt, pairedAt)) {
    return undefined;
  }

  const { emptyTrashDays } = fleet.automation;
  const result: InspectionResult = { _tag: "Inspected", inspection };
  const scanned = checkout.status._tag === "Read" ? checkout.status.git.stashes : noStashes;
  const worktrees = linkedWorktrees(checkout).filter(({ state }) => state === "Present");

  const page = pageOf(
    "Trash",
    id,
    `Give inspectionId to move this copy to the Trash on its machine, with everything in it and its linkedWorktrees. The inspection didn't check inside those worktrees, so inspect each one first. Stash messages are from the last scan. Caches move with the copy by default. Set removeCaches to true to ask your person to delete them for good when moving it. ${trashDeadline(fleet)} The restore area puts it back. Tell your person about anything only this copy has before you move it.${clonesHelp(inspection.borrowingClones, "until you restore it")}`,
    [
      {
        key: location(machineId, path),
        current: {
          ...copy,
          blocked: checkout.unavailable ? unavailable : machineProblem(machine),
          ...summariseInspection(result),
          ...namesInspected(result),
          stashes: {
            total: inspection.stashes,
            messages: scanned.items.map(({ message }) => message),
          },
          linkedWorktrees: worktrees.map(Struct.pick(["path", "branch"])),
          deletedForGoodAfterDays: emptyTrashDays,
        },
        identity: emptyTrashDays,
      },
    ],
  );

  return (
    page && {
      ...page,
      scanAgrees:
        scanned.total === inspection.stashes && worktrees.length === inspection.linkedWorktrees,
    }
  );
}

function deleteCopyPage(fleet: Fleet, held: HeldInspection, inspection: Inspection) {
  const inspected = findInspected(fleet, held);

  if (!inspected) {
    return undefined;
  }

  const { id, copy } = held;
  const result: InspectionResult = { _tag: "Inspected", inspection };

  return pageOf(
    "Delete",
    id,
    `Give inspectionId to ask your person to delete this copy for good, skipping the Trash. They see what only this copy has on a page and approve it there, and it can't be put back afterwards. To keep it for a while instead, use the trash area without removeCaches. Give a short reason for them to read, without secrets.${clonesHelp(inspection.borrowingClones, "for good")}`,
    [
      {
        key: location(copy.machineId, copy.path),
        current: {
          ...copy,
          blocked: inspected.current.blocked ?? deletionProblem(inspection),
          ...summariseInspection(result),
          ...namesInspected(result),
        },
        identity: null,
      },
    ],
  );
}

const putBack =
  "To put one back, list the restore area with its machine ID. It stays in the Trash until someone empties it.";

const resultHelp = {
  ShareArchive:
    "Check the restore-archive area on any connected machine. The original stays in Trash until it is emptied.",
  RestoreArchive: "The shared archive stays in place.",
  Archive: "To put a copy back, list the unarchive area with its machine ID.",
  Unarchive: "Each run that worked gives the copy's new path.",
  Trash:
    "The copy goes to the Trash on its machine, which holds its space, caches included, until it's emptied. To put it back, list the restore area with its machine ID.",
  DeleteBranches: `Each finished run says how many branches went to the Trash and which it kept. ${putBack}`,
  DropStashes: `Each finished run says how many stashes went to the Trash. ${putBack}`,
  RemoveWorktree:
    "If the run works, the worktree's folder and caches are gone. To get it back, run git worktree add with its path and branch, or with --detach, its path and its sha if it had no branch. savedCommits counts commits the worktree held on its own. Restore them from the Trash as one or more branches.",
  Restore: "A run that restored a copy or branch gives its path or name.",
};

const choose = {
  "delete-branches": "Give a repo key, machine ID or all to see the branches you can delete.",
  "drop-stashes": "Give a repo key, machine ID or all to see the stashes you can drop.",
  archive: "Give a repo key, machine ID or all to see the copies you can archive.",
  unarchive: "Give a repo key, machine ID or all to see the copies you can unarchive.",
  restore: "Give a repo key, machine ID or all to see what's in the Trash.",
  "empty-trash": "Give a repo key, machine ID or all to see what's in the Trash.",
};

const nothing = {
  "delete-branches": "No local branches match this target.",
  "drop-stashes": "No stashes match this target.",
  archive: "Choose a listed repo or a machine with copies to archive.",
  unarchive: "Nothing in the Archive matches this target.",
  restore: "Nothing in the Trash matches this target.",
  "empty-trash": "Nothing in the Trash matches this target.",
};

function listedRepositories(fleet: Fleet, area: keyof typeof choose) {
  if (area === "restore" || area === "empty-trash") {
    return trashEntries(fleet).map(({ repositoryKey, repositoryLabel }) => ({
      key: repositoryKey,
      label: repositoryLabel,
    }));
  }

  if (area === "archive") {
    return fleet.repositories;
  }

  return area === "unarchive" ? fleet.archive : [...fleet.archive, ...fleet.repositories];
}

function targetPage(fleet: Fleet, area: keyof typeof choose, target: string) {
  if (area === "restore" || area === "empty-trash") {
    return trashItemsPage(fleet, area === "restore" ? "Restore" : "Purge", target);
  }

  if (area === "delete-branches") {
    return branchesPage(fleet, target);
  }

  return area === "drop-stashes"
    ? stashesPage(fleet, target)
    : placePage(fleet, cleanupAreas[area], target);
}

type Available = Extract<SharedArchivePage, { _tag: "Available" }>;

function sharePage(
  fleet: Fleet,
  held: HeldInspection,
  page: Available,
  borrowingClones: Inspection["borrowingClones"],
) {
  const { machineId, path } = held.copy;
  const machine = fleet.machines.find((m) => m.id === machineId);

  if (!machine || !page.review || !findInspected(fleet, held)) {
    return undefined;
  }

  return pageOf(
    "ShareArchive",
    held.id,
    "Give inspectionId to save the files and a separate Git bundle. Anyone with share access can read them. The original, including excluded files, moves to Trash. " +
      trashDeadline(fleet) +
      clonesHelp(borrowingClones, "until you restore it from the Trash"),
    [
      {
        key: location(machineId, path),
        current: {
          ...held.copy,
          ...page.review,
          ...(borrowingClones && { borrowingClones }),
          blocked: machineProblem(machine),
          inspectionId: held.id,
        },
        identity: [page.share, page.review, held.pairedAt, fleet.automation.emptyTrashDays],
      },
    ],
  );
}

function archivePath(machine: Machine, record: SharedRecord) {
  const root = machine.discoveryRoots[0];

  return root
    ? expandHome(root.path, machine.info.homeDirectory).replace(/\/$/, "") +
        "/" +
        record.originalPath.slice(record.originalPath.lastIndexOf("/") + 1)
    : null;
}

function restorePage(fleet: Fleet, machineId: MachineId, page: Available) {
  const machine = fleet.machines.find((m) => m.id === machineId);

  if (!machine) {
    return undefined;
  }

  return pageOf(
    "RestoreArchive",
    machineId,
    "Give target and id to restore a new copy. To change the destination, give path directly inside a repo folder. Existing folders are never replaced. The archive stays on the share.",
    page.entries
      .filter((entry) => !entry.deleting)
      .map(({ record, sourceName }) => {
        const path = archivePath(machine, record);

        return {
          key: record.id,
          current: {
            id: record.id,
            machineId,
            machine: machineLabel(machine),
            originalPath: record.originalPath,
            sourceMachine: sourceName,
            archivedAt: record.archivedAt.toJSON(),
            storedBytes: record.storedBytes,
            path,
            blocked: path ? machineProblem(machine) : "Add a repository folder first.",
          },
          identity: [record, machine.pairedAt, path],
        };
      }),
  );
}

function deleteArchivePage(fleet: Fleet, machineId: MachineId, page: Available) {
  const machine = fleet.machines.find((m) => m.id === machineId);

  if (!machine) {
    return undefined;
  }

  return pageOf(
    "DeleteArchive",
    machineId,
    "Give target and ids to ask for permanent deletion. This skips the Trash. matchingIds lists copies that had the same files when saved. Checkouts can have different local changes.",
    page.entries.map((entry) => {
      const { record, sourceName } = entry;
      const copies = archiveCopies(fleet, page.entries, entry);

      return {
        key: record.id,
        current: {
          id: record.id,
          machineId,
          machine: machineLabel(machine),
          originalPath: record.originalPath,
          sourceMachine: sourceName,
          archivedAt: record.archivedAt.toJSON(),
          storedBytes: record.storedBytes,
          deleting: Boolean(entry.deleting),
          ...copies,
          blocked: machineProblem(machine, "DeleteArchive"),
        },
        identity: [record, machine.pairedAt, copies],
      };
    }),
  );
}

export function cleanupActions(
  { find }: Pick<Effect.Success<typeof checkoutInspections>, "find">,
  shared: Effect.Success<typeof inspectSharedArchive>,
  reviews: Cache.Cache<string, Available, ActionChanged>,
  findBorrowingClones: InspectionRequests["Service"]["borrowingClones"],
) {
  const withBorrowingClones = Effect.fnUntraced(function* (
    fleet: Fleet,
    page: NonNullable<ReturnType<typeof placePage>>,
  ) {
    const able = new Set(
      fleet.machines.flatMap(({ id, connection }) =>
        connection._tag === "Online" && connection.capabilities.findsBorrowingClones ? [id] : [],
      ),
    );

    const copies = page.current.filter(
      ({ blocked, machineId }) => blocked === null && able.has(machineId),
    );

    const found = new Map<string, Inspection["borrowingClones"]>();

    yield* Effect.forEach(
      Map.groupBy(copies, ({ machineId }) => machineId).values(),
      Effect.forEach(
        ({ machineId, path }) =>
          findBorrowingClones(machineId, path).pipe(
            Effect.map((clones) => found.set(location(machineId, path), clones ?? undefined)),
          ),
        { concurrency: lookupsPerMachine, discard: true },
      ),
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.timeoutOption(longestCloneLookup));

    const breaking = [...found.values()].find((clones) => clones !== undefined);

    return {
      ...page,
      current: page.current.map((copy) => {
        const borrowingClones = found.get(location(copy.machineId, copy.path));

        return { ...copy, ...(borrowingClones && { borrowingClones }) };
      }),
      help:
        page.help +
        clonesHelp(breaking, "until you unarchive it") +
        (found.size < copies.length ? clonesUnchecked : ""),
    };
  });

  const reviewKey = (caller: Grant, area: string, target: string) =>
    JSON.stringify([caller.owner, caller.id, area, target]);

  const inspected = Effect.fnUntraced(function* (caller: Grant, target: string | undefined) {
    if (target === undefined) {
      return yield* invalid("Inspect the copy first, then give its inspection ID as target.");
    }

    const held = yield* find(caller, target);
    const answer = yield* Deferred.poll(held.answer);

    if (Option.isNone(answer)) {
      return yield* invalid("The machine is still checking. List the inspection area first.");
    }

    const result = yield* answer.value;

    if (result._tag === "Failed") {
      return yield* invalid("This inspection failed. Inspect the copy again.");
    }

    return { held, result };
  });

  const inspectedCopy = Effect.fnUntraced(function* (caller: Grant, target: string | undefined) {
    const { held, result } = yield* inspected(caller, target);

    return result._tag === "Inspected"
      ? { held, inspection: result.inspection }
      : yield* invalid(
          "This inspection is of a linked worktree. Inspect the main copy, or list the remove-worktree area.",
        );
  });

  const inspectedWorktree = Effect.fnUntraced(function* (
    caller: Grant,
    target: string | undefined,
  ) {
    const { held, result } = yield* inspected(caller, target);

    return result._tag === "WorktreeInspected"
      ? { held, inspection: result.inspection }
      : yield* invalid(
          "This inspection is of a main copy. Inspect a linked worktree to remove it, or list the trash area.",
        );
  });

  const read = Effect.fnUntraced(function* (
    caller: Grant,
    fleet: Fleet,
    area: CleanupArea,
    target: string | undefined,
  ) {
    if (area === "share-archive" || area === "restore-archive" || area === "delete-archive") {
      if (target === undefined) {
        return {
          current: fleet.machines
            .filter(
              (m) =>
                m.connection._tag === "Online" &&
                m.connection.capabilities.sharedArchive &&
                (area !== "delete-archive" || m.connection.capabilities.deletesArchives),
            )
            .map((m) => ({ machineId: m.id, name: machineLabel(m) })),
          help:
            area === "share-archive"
              ? "Inspect the main copy and give the inspection ID as target."
              : area === "delete-archive"
                ? "Give the machine ID to use for deletion as target."
                : "Give the destination machine ID as target.",
        };
      }

      const reviewed = area === "share-archive" ? yield* inspectedCopy(caller, target) : null;
      const held = reviewed?.held;
      const machineId = held?.copy.machineId ?? fleet.machines.find((m) => m.id === target)?.id;
      const machine = fleet.machines.find((m) => m.id === machineId);

      if (
        !machine ||
        machine.connection._tag !== "Online" ||
        !machine.connection.capabilities.sharedArchive
      ) {
        return yield* invalid("Choose a connected machine with a shared archive.");
      }

      if (area === "delete-archive" && !machine.connection.capabilities.deletesArchives) {
        return yield* invalid("Update the agent to delete saved copies.");
      }

      const page = yield* shared({ machineId: machine.id, path: held?.copy.path ?? "" });

      if (page._tag === "Failed") {
        return yield* invalid(page.message);
      }

      yield* Cache.set(reviews, reviewKey(caller, area, target), page);

      const result = reviewed
        ? sharePage(fleet, reviewed.held, page, reviewed.inspection.borrowingClones)
        : area === "delete-archive"
          ? deleteArchivePage(fleet, machine.id, page)
          : restorePage(fleet, machine.id, page);

      return (
        result ?? (yield* invalid(held ? replaced : "No saved copies are available on this share."))
      );
    }

    if (area === "trash") {
      const { held, inspection } = yield* inspectedCopy(caller, target);
      const page = trashPage(fleet, held, inspection);

      if (!page) {
        return yield* invalid(replaced);
      }

      const { scanAgrees, ...reviewed } = page;

      return scanAgrees ? { ...reviewed, current: page.current[0] } : yield* invalid(scanDisagrees);
    }

    if (area === "delete-copy") {
      const { held, inspection } = yield* inspectedCopy(caller, target);
      const page = deleteCopyPage(fleet, held, inspection);

      return page ? { ...page, current: page.current[0] } : yield* invalid(replaced);
    }

    if (area === "remove-worktree") {
      const { held, inspection } = yield* inspectedWorktree(caller, target);
      const page = worktreePage(fleet, held, inspection);

      return page ? { ...page, current: page.current[0] } : yield* invalid(replaced);
    }

    if (target === undefined) {
      const repositories = new Map(
        listedRepositories(fleet, area).map(({ key, label }) => [key, { key, label }]),
      );

      return { current: [...repositories.values()], help: choose[area] };
    }

    if (area === "archive") {
      const page = placePage(fleet, "Archive", target) ?? (yield* invalid(nothing[area]));

      return yield* withBorrowingClones(fleet, page);
    }

    return targetPage(fleet, area, target) ?? (yield* invalid(nothing[area]));
  });

  const selection = Effect.fnUntraced(function* (
    caller: Grant,
    action: CleanupAction,
    current: Fleet,
  ) {
    if (action._tag === "ShareArchive") {
      const { held, inspection } = yield* inspectedCopy(caller, action.input.inspectionId);
      const page = yield* Cache.get(reviews, reviewKey(caller, "share-archive", held.id));

      if (!page.review) {
        return yield* new ActionChanged();
      }

      return {
        runs: Arr.of<TargetedRun>({
          machineId: held.copy.machineId,
          request: {
            _tag: "ShareArchive",
            path: held.copy.path,
            fingerprint: page.review.fingerprint,
          },
        }),
        pageIn: (fleet: Fleet) => sharePage(fleet, held, page, inspection.borrowingClones),
      };
    }

    if (action._tag === "DeleteArchive") {
      const { target, ids } = action.input;
      const page = yield* Cache.get(reviews, reviewKey(caller, "delete-archive", target));
      const machine = current.machines.find((m) => m.id === target);

      const entries = yield* Effect.forEach(ids, (id) => {
        const entry = page.entries.find((item) => item.record.id === id);

        return entry ? Effect.succeed(entry) : Effect.fail(new ActionChanged());
      });

      if (!machine || !Arr.isReadonlyArrayNonEmpty(entries)) {
        return yield* new ActionChanged();
      }

      return {
        runs: Arr.map(entries, ({ record }): TargetedRun => ({
          machineId: target,
          request: { _tag: "DeleteArchive", record },
        })),
        pageIn: (fleet: Fleet) => deleteArchivePage(fleet, target, page),
        ask: () => ({
          action: action._tag,
          ...archiveDeletionRequest(machineLabel(machine), target, entries),
        }),
      };
    }

    if (action._tag === "RestoreArchive") {
      const { target, id } = action.input;
      const page = yield* Cache.get(reviews, reviewKey(caller, "restore-archive", target));
      const record = page.entries.find((entry) => entry.record.id === id)?.record;
      const machine = current.machines.find((m) => m.id === target);
      const path = action.input.path ?? (record && machine && archivePath(machine, record));

      if (!record || !path || !machine) {
        return yield* new ActionChanged();
      }

      const check = checkCloneDestination({
        destination: path,
        home: machine.info.homeDirectory,
        roots: machine.discoveryRoots.map((root) => root.path),
        archive: machine.archiveFolder,
      });

      if (
        check._tag !== "Valid" ||
        check.path.split("/").slice(0, -1).join("/") !==
          expandHome(check.root, machine.info.homeDirectory).replace(/\/$/, "")
      ) {
        return yield* invalid("Choose a new folder directly inside a repo folder.");
      }

      return {
        runs: Arr.of<TargetedRun>({
          machineId: target,
          request: { _tag: "RestoreArchive", path: check.path, record },
        }),
        pageIn: (fleet: Fleet) => restorePage(fleet, target, page),
      };
    }

    if (action._tag === "Trash") {
      const { held, inspection } = yield* inspectedCopy(caller, action.input.inspectionId);
      const { machineId, path } = held.copy;
      const { fingerprint } = inspection;

      const removeCaches = action.input.removeCaches === true;

      if (removeCaches && !inspection.cacheDeletionFingerprint?.startsWith("caches:")) {
        return yield* invalid(
          "Update the machine's agent and inspect the copy again before deleting caches.",
        );
      }

      if (removeCaches && !inspection.caches.length) {
        return yield* invalid(
          "No caches were found. Omit removeCaches to move the copy to the Trash.",
        );
      }

      return {
        runs: Arr.of<TargetedRun>({
          machineId,
          request: { _tag: "Trash", path, fingerprint, removeCaches },
        }),
        pageIn: (fleet: Fleet) => trashPage(fleet, held, inspection),
        ...(removeCaches && {
          ask: (fleet: Fleet) => ({
            action: action._tag,
            ...removalRequest(fleet, action._tag, held, inspection),
          }),
        }),
      };
    }

    if (action._tag === "DeleteCopy") {
      const { held, inspection } = yield* inspectedCopy(caller, action.input.inspectionId);
      const { machineId, path } = held.copy;
      const { fingerprint } = inspection;

      return {
        runs: Arr.of<TargetedRun>({
          machineId,
          request: { _tag: "Delete", path, fingerprint, discardUniqueWork: true },
        }),
        pageIn: (fleet: Fleet) => deleteCopyPage(fleet, held, inspection),
        ask: (fleet: Fleet) => ({
          action: action._tag,
          ...removalRequest(fleet, action._tag, held, inspection),
        }),
      };
    }

    if (action._tag === "RemoveWorktree") {
      const { inspectionId: id, changes } = action.input;
      const { held, inspection } = yield* inspectedWorktree(caller, id);
      const { machineId, path } = held.copy;

      return {
        runs: Arr.of<TargetedRun>({
          machineId,
          request: {
            _tag: "RemoveWorktree",
            path: held.clonePath,
            worktree: path,
            fingerprint: inspection.fingerprint,
            discardChanges: false,
            deleteBranch: null,
          },
        }),
        pageIn: (fleet: Fleet) => worktreePage(fleet, held, inspection),
        ...(removalNeedsApproval(inspection) && {
          ask: (fleet: Fleet) => ({
            action: action._tag,
            ...removalRequest(fleet, action._tag, held, inspection, changes),
          }),
        }),
      };
    }

    const { target } = action.input;

    if (action._tag === "DeleteBranches") {
      return {
        runs: Arr.map(perCopy(action.input.branches), (branches): TargetedRun => ({
          machineId: branches[0].machineId,
          request: {
            _tag: "DeleteBranches",
            path: branches[0].path,
            branches: Arr.map(branches, Struct.pick(["name", "sha"])),
          },
        })),
        pageIn: (fleet: Fleet) => branchesPage(fleet, target),
      };
    }

    if (action._tag === "DropStashes") {
      return {
        runs: Arr.map(perCopy(action.input.stashes), (stashes): TargetedRun => ({
          machineId: stashes[0].machineId,
          request: {
            _tag: "DropStashes",
            path: stashes[0].path,
            stashes: Arr.map(stashes, ({ sha }, index) => ({ index, sha })),
          },
        })),
        pageIn: (fleet: Fleet) => stashesPage(fleet, target),
      };
    }

    if (action._tag === "Restore") {
      return {
        runs: Arr.map(action.input.items, ({ machineId, item }): TargetedRun => ({
          machineId,
          request: { _tag: "Restore", target: item },
        })),
        pageIn: (fleet: Fleet) => trashItemsPage(fleet, "Restore", target),
      };
    }

    if (action._tag === "EmptyTrash") {
      const { items } = action.input;

      return {
        runs: Arr.map(items, ({ machineId, item }): TargetedRun => ({
          machineId,
          request: { _tag: "Purge", target: item },
        })),
        pageIn: (fleet: Fleet) => trashItemsPage(fleet, "Purge", target),
        ask: (fleet: Fleet) => ({
          action: action._tag,
          ...trashDeletionRequest(fleet, { items }),
        }),
      };
    }

    return {
      runs: Arr.map(action.input.copies, ({ machineId, path }): TargetedRun => ({
        machineId,
        request: { _tag: action._tag, path },
      })),
      pageIn: (fleet: Fleet) => placePage(fleet, action._tag, target),
    };
  });

  const plan = Effect.fnUntraced(function* (
    caller: Grant,
    fleet: Fleet,
    action: CleanupAction,
    review: Reviewed,
  ) {
    const { runs, pageIn, ask } = yield* selection(caller, action, fleet);
    const page = pageIn(fleet);

    if (!page) {
      return yield* new ActionChanged();
    }

    const reviewed = yield* review(page);
    const keysByRun = runs.map(({ machineId, request }) => runKeys(machineId, request));
    const keys = keysByRun.flat();

    if (new Set(keys).size !== keys.length || !keys.every((key) => reviewed.has(key))) {
      return yield* invalid("Choose each item once from the list you reviewed.");
    }

    const matches = (current: Identities, chosen: ReadonlyArray<string>) =>
      chosen.every((key) => matchesReview(reviewed, current, key));

    const unchanged = keysByRun.filter((chosen) => matches(page.identities, chosen)).flat();

    if (!unchanged.length) {
      return yield* new ActionChanged();
    }

    const problem = unchanged.map((key) => page.blocked.get(key)).find(Boolean);

    if (problem) {
      return yield* blockedAction(problem);
    }

    return {
      ask: ask?.(fleet),
      request: { _tag: "Targeted", runs } satisfies BatchRequest,
      help: [
        ...(action._tag === "DeleteCopy" ||
        action._tag === "EmptyTrash" ||
        action._tag === "DeleteArchive"
          ? []
          : [resultHelp[action._tag]]),
        ...(action._tag === "Trash" ? [trashDeadline(fleet)] : []),
      ].join(" "),
      check: (latest: Fleet) => {
        const current: Identities = pageIn(latest)?.identities ?? new Map();

        return (machineId: MachineId, _path: string, _key: string | null, request: ActionRequest) =>
          matches(current, runKeys(machineId, request)) ? null : changed;
      },
    };
  });

  return { read, plan };
}
