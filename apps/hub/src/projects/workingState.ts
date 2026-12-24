import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { conflictedFiles } from "@fleetfrog/protocol/domain/checkout";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { WorkingState } from "@fleetfrog/protocol/projects";

export function workingState({ status, worktree, github }: Checkout): WorkingState | null {
  if (status._tag === "Failed") {
    return null;
  }

  const { head, operation, changed, untracked, stashes, branches } = status.git;
  const upstream = head._tag === "Branch" && !head.upstream?.gone ? head.upstream : null;

  return {
    uncommitted: changed.total + untracked.total,
    conflicts: conflictedFiles(status.git),
    operation,
    ahead: upstream?.ahead ?? null,
    behind: upstream?.behind ?? null,
    ...(worktree._tag === "Main" && {
      stashes: stashes.total,
      unpushedBranches: branches.items.filter(
        ({ name, tip }) =>
          tip !== null &&
          branchStanding({ name, tip }, github?.mergedPullRequests ?? [])._tag === "LocalOnly",
      ).length,
    }),
  };
}
