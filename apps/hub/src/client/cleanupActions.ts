import { Array as Arr, Deferred, Effect, Equal, Option, Schema, Struct } from "effect";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { TrashTarget, type ActionRequest } from "@fleetfrog/protocol/domain/action";
import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import {
  archivePlan,
  linkedWorktrees,
  unarchivePlan,
} from "@fleetfrog/protocol/domain/archivePlan";
import { trashKeptUntil } from "@fleetfrog/protocol/domain/automation";
import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { trashEntries, type TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

import {
  namesInspected,
  summariseInspection,
  type checkoutInspections,
  type HeldInspection,
} from "./checkoutInspections.ts";
import { blockedAction, changed, location, matchesReview, unavailable } from "./gitActions.ts";
import { revisionOf } from "./settingActions.ts";

import type { BatchRequest, TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { Inspection, InspectionResult } from "@fleetfrog/protocol/domain/trash";

import type { Grant } from "../approvals/approvalRequests.ts";
import type { Identities, Reviewed } from "./gitActions.ts";

const Copies = Schema.Struct({
  target: Schema.NonEmptyString,
  copies: Schema.NonEmptyArray(
    Schema.Struct({ machineId: MachineId, path: Schema.NonEmptyString }),
  ).check(Schema.isMaxLength(maximumBatchRuns)),
});

export const cleanupInputs = {
  Archive: { input: Copies },
  Unarchive: { input: Copies },
  Trash: { input: Schema.Struct({ inspectionId: Schema.NonEmptyString }) },
  Restore: {
    input: Schema.Struct({
      target: Schema.NonEmptyString,
      items: Schema.NonEmptyArray(Schema.Struct({ machineId: MachineId, item: TrashTarget })).check(
        Schema.isMaxLength(maximumBatchRuns),
      ),
    }),
  },
};

const CleanupAction = Schema.TaggedUnion(cleanupInputs);
type CleanupAction = typeof CleanupAction.Type;

export const cleanupAreas = {
  archive: "Archive",
  unarchive: "Unarchive",
  trash: "Trash",
  restore: "Restore",
} as const;

type CleanupArea = keyof typeof cleanupAreas;

interface Entry<Current> {
  readonly key: string;
  readonly current: Current;
  readonly identity: unknown;
}

const invalid = (reason: string) => new InvalidAction({ reason });

function itemKey(machineId: MachineId, item: TrashTarget) {
  return JSON.stringify(
    item._tag === "Checkout"
      ? [machineId, item._tag, item.id]
      : [machineId, item._tag, item.path, item.ref],
  );
}

function runKey(machineId: MachineId, request: ActionRequest) {
  if (request._tag === "Restore") {
    return itemKey(machineId, request.target);
  }

  return "path" in request ? location(machineId, request.path) : machineId;
}

function machineProblem(machine: Machine) {
  const label = machineLabel(machine);
  const blocker = actionBlocker(machine, "Trash");

  if (blocker === null) {
    return null;
  }

  if (!machine.features.repositories) {
    return `Turn on Repositories for ${label} first.`;
  }

  return blocker._tag === "MachineOffline"
    ? `${label} is offline. Reconnect it first.`
    : `${label} doesn't allow cleanup actions.`;
}

function pageOf<Current extends { readonly blocked: string | null }>(
  action: CleanupAction["_tag"],
  target: string,
  help: string,
  entries: ReadonlyArray<Entry<Current>>,
) {
  if (!entries.length) {
    return undefined;
  }

  const identities = new Map(
    entries.map(({ key, identity }) => [key, revisionOf(action, identity)]),
  );

  return {
    current: entries.map(({ current }) => current),
    revision: revisionOf(action, [target, ...identities]),
    help,
    identities,
    blocked: new Map(entries.map(({ key, current: { blocked } }) => [key, blocked])),
  };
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

function restorePage(fleet: Fleet, target: string) {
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
        blocked: machineProblem(machine),
      };

      return { key: itemKey(machine.id, item), current, identity: [current, machine.pairedAt] };
    });

  return pageOf(
    "Restore",
    target,
    "Give the machineId and item of each one. A copy goes back to its original path with its worktrees, a branch to its repo and a stash to its stash list. FleetFrog picks another name if the old one is taken. It deletes a copy for good after keptUntil. An item without a date stays until someone empties the Trash.",
    entries,
  );
}

const trashDeadline = ({ automation: { emptyTrashDays } }: Fleet) =>
  emptyTrashDays === null
    ? "It stays there until someone empties the Trash."
    : `FleetFrog deletes it for good after ${emptyTrashDays} days there.`;

const noStashes = { total: 0, items: [] };

const scanDisagrees =
  "The last scan and this inspection found different stashes or linked worktrees, so they can't all be named. Rescan the machine, then inspect the copy again.";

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
    `Give inspectionId to move this copy to the Trash on its machine, with everything in it and its linkedWorktrees. The inspection didn't check inside those worktrees, so inspect each one first. Stash messages are from the last scan. Nothing here is deleted, so its caches keep using disk space until the Trash is emptied. ${trashDeadline(fleet)} The restore area puts it back. Tell your person about anything only this copy has before you move it.`,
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

const resultHelp = {
  Archive: "To put a copy back, list the unarchive area with its machine ID.",
  Unarchive: "Each run that worked gives the copy's new path.",
  Trash:
    "The copy goes to the Trash on its machine, which holds its space, caches included, until it's emptied. To put it back, list the restore area with its machine ID.",
  Restore: "A run that restored a copy or branch gives its path or name.",
};

const choose = {
  archive: "Give a repo key, machine ID or all to see the copies you can archive.",
  unarchive: "Give a repo key, machine ID or all to see the copies you can unarchive.",
  restore: "Give a repo key, machine ID or all to see what's in the Trash.",
};

const nothing = {
  archive: "Choose a listed repo or a machine with copies to archive.",
  unarchive: "Nothing in the Archive matches this target.",
  restore: "Nothing in the Trash matches this target.",
};

export function cleanupActions({ find }: Pick<Effect.Success<typeof checkoutInspections>, "find">) {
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

    if (result._tag === "WorktreeInspected") {
      return yield* invalid(
        "This inspection is of a linked worktree. Inspect the main copy to move it to the Trash.",
      );
    }

    if (result._tag === "Failed") {
      return yield* invalid("This inspection failed. Inspect the copy again.");
    }

    return { held, inspection: result.inspection };
  });

  const read = Effect.fnUntraced(function* (
    caller: Grant,
    fleet: Fleet,
    area: CleanupArea,
    target: string | undefined,
  ) {
    if (area === "trash") {
      const { held, inspection } = yield* inspected(caller, target);
      const page = trashPage(fleet, held, inspection);

      if (!page) {
        return yield* invalid(
          "The copy at this path isn't the one you inspected any more. Inspect it again.",
        );
      }

      const { scanAgrees, ...reviewed } = page;

      return scanAgrees ? { ...reviewed, current: page.current[0] } : yield* invalid(scanDisagrees);
    }

    if (target === undefined) {
      const repositories =
        area === "restore"
          ? new Map(
              trashEntries(fleet).map(({ repositoryKey, repositoryLabel }) => [
                repositoryKey,
                { key: repositoryKey, label: repositoryLabel },
              ]),
            ).values()
          : fleet[area === "archive" ? "repositories" : "archive"].map(
              Struct.pick(["key", "label"]),
            );

      return { current: [...repositories], help: choose[area] };
    }

    const page =
      area === "restore"
        ? restorePage(fleet, target)
        : placePage(fleet, cleanupAreas[area], target);

    return page ?? (yield* invalid(nothing[area]));
  });

  const selection = Effect.fnUntraced(function* (caller: Grant, action: CleanupAction) {
    if (action._tag === "Trash") {
      const { held, inspection } = yield* inspected(caller, action.input.inspectionId);
      const { machineId, path } = held.copy;
      const { fingerprint } = inspection;

      return {
        runs: Arr.of<TargetedRun>({
          machineId,
          request: { _tag: "Trash", path, fingerprint, removeCaches: false },
        }),
        pageIn: (fleet: Fleet) => trashPage(fleet, held, inspection),
      };
    }

    const { target } = action.input;

    if (action._tag === "Restore") {
      return {
        runs: Arr.map(action.input.items, ({ machineId, item }): TargetedRun => ({
          machineId,
          request: { _tag: "Restore", target: item },
        })),
        pageIn: (fleet: Fleet) => restorePage(fleet, target),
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
    const { runs, pageIn } = yield* selection(caller, action);
    const page = pageIn(fleet);

    if (!page) {
      return yield* new ActionChanged();
    }

    const reviewed = yield* review(page);
    const keys = runs.map(({ machineId, request }) => runKey(machineId, request));

    if (new Set(keys).size !== keys.length || !keys.every((key) => reviewed.has(key))) {
      return yield* invalid("Choose each item once from the list you reviewed.");
    }

    const matches = (current: Identities, key: string) => matchesReview(reviewed, current, key);
    const unchanged = keys.filter((key) => matches(page.identities, key));

    if (!unchanged.length) {
      return yield* new ActionChanged();
    }

    const problem = unchanged.map((key) => page.blocked.get(key)).find(Boolean);

    if (problem) {
      return yield* blockedAction(problem);
    }

    return {
      request: { _tag: "Targeted", runs } satisfies BatchRequest,
      help: [
        resultHelp[action._tag],
        ...(action._tag === "Trash" ? [trashDeadline(fleet)] : []),
      ].join(" "),
      check: (latest: Fleet) => {
        const current: Identities = pageIn(latest)?.identities ?? new Map();

        return (machineId: MachineId, _path: string, _key: string | null, request: ActionRequest) =>
          matches(current, runKey(machineId, request)) ? null : changed;
      },
    };
  });

  return { read, plan };
}
