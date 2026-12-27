import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { conflictedFiles } from "@fleetfrog/protocol/domain/checkout";

import type { Checkout, LocalBranch, MergedPullRequest } from "@fleetfrog/protocol/domain/checkout";
import type { WorkingState } from "@fleetfrog/protocol/projects";

function unpushedCommits(
  { name, tip }: Pick<LocalBranch, "name" | "tip">,
  merged: readonly MergedPullRequest[],
) {
  if (tip === null) {
    return null;
  }

  const standing = branchStanding({ name, tip }, merged);

  return standing._tag === "LocalOnly" ? standing.commits : 0;
}

export function workingState({ status, worktree, github }: Checkout): WorkingState | null {
  if (status._tag === "Failed") {
    return null;
  }

  const { head, operation, changed, untracked, stashes, branches } = status.git;
  const merged = github?.mergedPullRequests ?? [];
  const upstream = head._tag === "Branch" && !head.upstream?.gone ? head.upstream : null;
  const current = branches.items.find(({ name }) => head._tag === "Branch" && name === head.name);
  const detached = head._tag === "Detached" ? head.unpushedCommits : undefined;

  return {
    uncommitted: changed.total + untracked.total,
    conflicts: conflictedFiles(status.git),
    operation,
    ahead:
      (current ? unpushedCommits(current, merged) : null) ?? upstream?.ahead ?? detached ?? null,
    behind: upstream?.behind ?? null,
    ...(worktree._tag === "Main" && {
      stashes: stashes.total,
      unpushedBranches:
        branches.total > branches.items.length
          ? null
          : branches.items
              .filter((branch) => unpushedCommits(branch, merged))
              .map(({ name }) => name),
    }),
  };
}
