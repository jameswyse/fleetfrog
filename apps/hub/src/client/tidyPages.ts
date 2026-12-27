import { tidyCandidates } from "@fleetfrog/protocol/domain/branchTidying";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { branchesInOtherWorktrees } from "@fleetfrog/protocol/domain/switchEligibility";
import { outlineCell } from "@fleetfrog/protocol/domain/workingTrees";

import {
  inspectableCopies,
  namesInspected,
  summariseInspection,
  type HeldInspection,
} from "./checkoutInspections.ts";
import { machineProblem, pageOf } from "./cleanupPage.ts";
import { location, unavailable } from "./gitActions.ts";

import type { TidyCandidate } from "@fleetfrog/protocol/domain/branchTidying";
import type { Operation } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { InspectionResult, WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

export const branchKey = (
  machineId: MachineId,
  path: string,
  { name, sha }: { readonly name: string; readonly sha: string | null },
) => JSON.stringify([machineId, path, name, sha]);

export const stashKey = (
  machineId: MachineId,
  path: string,
  { sha }: { readonly sha: string | null },
) => JSON.stringify([machineId, path, sha]);

function readClones(fleet: Fleet, target: string) {
  return [...fleet.repositories, ...fleet.archive].flatMap((repository) =>
    fleet.machines
      .filter(({ id }) => target === "all" || target === id || target === repository.key)
      .flatMap((machine) =>
        outlineCell({
          entries: repository.checkouts.filter(({ machineId }) => machineId === machine.id),
          ignoredBranches: [],
        }).flatMap(({ anchor, unreportedBranches }) => {
          if (anchor === null) {
            return [];
          }

          const { checkout, git } = anchor;

          return [
            {
              repository,
              checkout,
              git,
              unreportedBranches,
              machineId: machine.id,
              pairedAt: machine.pairedAt,
              blocked: checkout.unavailable ? unavailable : machineProblem(machine),
              copy: {
                machineId: machine.id,
                machine: machineLabel(machine),
                path: checkout.path,
                repositoryKey: repository.key,
              },
            },
          ];
        }),
      ),
  );
}

function describeCandidate({ tip, standing, isDefault }: TidyCandidate) {
  return {
    sha: tip.sha,
    subject: tip.subject,
    committedAt: tip.committedAt.toJSON(),
    isDefault,
    standing: standing._tag,
    commitsOnlyHere: standing._tag === "LocalOnly" ? standing.commits : 0,
  };
}

const branchHelp =
  "Give the machineId, path, name and sha of each branch. It leaves its repo and goes to the Trash on its machine, where the restore area puts it back. Merged and MergedPullRequest mean its work is already in the default branch or a merged pull request. Pushed means the remote has it. LocalOnly means commitsOnlyHere commits exist nowhere else, so tell your person before you delete it. Everything here is from the last scan. A branch with newer commits is kept.";

export function branchesPage(fleet: Fleet, target: string) {
  const clones = readClones(fleet, target);

  const entries = clones.flatMap(
    ({ repository, checkout, git, machineId, pairedAt, blocked, copy }) => {
      const { candidates, kept, ignored } = tidyCandidates({
        checkout,
        git,
        ignoredBranches: fleet.cleanup.ignoredBranches,
        inOtherWorktrees: branchesInOtherWorktrees({ repository, machineId, checkout }),
      });

      const rows = [
        ...candidates.map((candidate) => ({
          name: candidate.name,
          blocked,
          ...describeCandidate(candidate),
        })),
        ...kept.map(({ name, reason }) => ({ name, sha: null, blocked: reason })),
        ...ignored.map((name) => ({
          name,
          sha: null,
          blocked: "The Cleanup settings ignore this branch.",
        })),
      ];

      return rows.map((row) => ({
        key: branchKey(machineId, copy.path, row),
        current: { ...copy, ...row },
        identity: [
          pairedAt,
          row.blocked,
          "standing" in row ? [row.standing, row.commitsOnlyHere, row.isDefault] : null,
        ],
      }));
    },
  );

  const unreported = clones.reduce((total, clone) => total + clone.unreportedBranches, 0);

  return pageOf(
    "DeleteBranches",
    target,
    unreported === 0
      ? branchHelp
      : `${branchHelp} Branches the scan left out: ${unreported}. They appear as others go.`,
    entries,
  );
}

const stashHelp =
  "Give the machineId, path and sha of each stash. It leaves the stash list and goes to the Trash on its machine, where the restore area puts it back. A stash is only on its machine, so tell your person what you're dropping. Stashes made since the last scan are left alone.";

export function stashesPage(fleet: Fleet, target: string) {
  const clones = readClones(fleet, target);

  const entries = clones.flatMap(({ git, machineId, pairedAt, blocked, copy }) =>
    git.stashes.items.map(({ index, sha, message }) => ({
      key: stashKey(machineId, copy.path, { sha }),
      current: {
        ...copy,
        index,
        sha,
        message,
        blocked:
          sha === null
            ? "The machine's agent didn't report its commit. Update FleetFrog on it first."
            : blocked,
      },
      identity: [pairedAt, blocked],
    })),
  );

  const unreported = clones.reduce(
    (total, { git: { stashes } }) => total + stashes.total - stashes.items.length,
    0,
  );

  return pageOf(
    "DropStashes",
    target,
    unreported === 0
      ? stashHelp
      : `${stashHelp} Stashes the scan left out: ${unreported}. They appear as others go.`,
    entries,
  );
}

function worktreeProblem(
  { changedFiles, untrackedFiles, ignored, locked, missing, nestedRepository }: WorktreeInspection,
  operation: Operation | null,
) {
  if (changedFiles + untrackedFiles > 0) {
    return "It has changed or untracked files. Commit or stash them, then inspect it again.";
  }

  if (operation !== null) {
    return `A ${operation} is in progress. Finish or abort it, then inspect it again.`;
  }

  if (nestedRepository !== null) {
    return `It holds another repo at ${nestedRepository}. Move that somewhere else, then inspect it again.`;
  }

  if (ignored.total > 0) {
    return "Removing it would delete the files under ignored for good. Your person can remove it in the dashboard, or move them somewhere else and inspect it again.";
  }

  if (locked !== null) {
    return "It's locked against removal. Your person can remove it in the dashboard.";
  }

  return missing?.parentMissing
    ? "Its folder and the folder above it are gone, perhaps on a disk that isn't connected. Your person can remove it in the dashboard."
    : null;
}

export function worktreePage(
  fleet: Fleet,
  { id, copy, clonePath, repositoryKey, pairedAt }: HeldInspection,
  inspection: WorktreeInspection,
) {
  const inspected = inspectableCopies(fleet, repositoryKey).find(
    ({ current, selection, pairedAt: pairedNow }) =>
      selection.worktree === copy.path &&
      selection.path === clonePath &&
      current.machineId === copy.machineId &&
      pairedNow.epochMilliseconds === pairedAt.epochMilliseconds,
  );

  if (!inspected) {
    return undefined;
  }

  const { current, operation, agentOutdated } = inspected;
  const result: InspectionResult = { _tag: "WorktreeInspected", inspection };

  return pageOf(
    "RemoveWorktree",
    id,
    "Give inspectionId to remove this linked worktree. Its folder is deleted, with the listed caches, which tools rebuild. Its branch stays in the repo. Commits on a detached HEAD that no branch holds go to the Trash as a branch. Commits it left behind earlier aren't saved.",
    [
      {
        key: location(copy.machineId, copy.path),
        current: {
          ...copy,
          repositoryPath: clonePath,
          blocked:
            current.blocked ??
            (agentOutdated
              ? "The machine's agent is older than this hub. Update FleetFrog on it first."
              : worktreeProblem(inspection, operation)),
          ...summariseInspection(result),
          ...namesInspected(result),
        },
        identity: null,
      },
    ],
  );
}
