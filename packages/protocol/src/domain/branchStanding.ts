import type { BranchTip, LocalBranch, MergedPullRequest } from "./checkout.ts";

export type BranchStanding =
  | { readonly _tag: "Merged" }
  | { readonly _tag: "MergedPullRequest"; readonly pullRequest: MergedPullRequest }
  | { readonly _tag: "Pushed" }
  | { readonly _tag: "LocalOnly"; readonly commits: number };

export function branchStanding(
  branch: Pick<LocalBranch, "name"> & { readonly tip: BranchTip },
  merged: ReadonlyArray<MergedPullRequest>,
): BranchStanding {
  if (branch.tip.merged) {
    return { _tag: "Merged" };
  }

  const pullRequest = merged.find(
    ({ branch: name, sha }) => name === branch.name && sha === branch.tip.sha,
  );

  if (pullRequest !== undefined) {
    return { _tag: "MergedPullRequest", pullRequest };
  }

  return branch.tip.pushed
    ? { _tag: "Pushed" }
    : { _tag: "LocalOnly", commits: branch.tip.localCommits };
}
