import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";

import type { BranchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import type {
  BranchTip,
  Checkout,
  GitStatus,
  LocalBranch,
} from "@fleetfrog/protocol/domain/checkout";

export interface TidyCandidate {
  readonly name: string;
  readonly tip: BranchTip;
  readonly standing: BranchStanding;
  readonly isDefault: boolean;
}

interface KeptBranch {
  readonly name: string;
  readonly reason: string;
}

interface BranchTidying {
  readonly candidates: ReadonlyArray<TidyCandidate>;
  readonly kept: ReadonlyArray<KeptBranch>;
  readonly ignored: ReadonlyArray<string>;
}

export function recentFirst(left: LocalBranch, right: LocalBranch): number {
  return (
    (right.tip?.committedAt.epochMilliseconds ?? 0) - (left.tip?.committedAt.epochMilliseconds ?? 0)
  );
}

export function tidyCandidates(options: {
  readonly checkout: Checkout;
  readonly git: GitStatus;
  readonly inOtherWorktrees: ReadonlyMap<string, string>;
  readonly ignoredBranches: ReadonlyArray<string>;
}): BranchTidying {
  const { git } = options;
  const current = git.head._tag === "Detached" ? null : git.head.name;
  const defaultBranch = git.defaultBranch ?? options.checkout.github?.defaultBranch ?? null;
  const merged = options.checkout.github?.mergedPullRequests ?? [];
  const candidates: Array<TidyCandidate> = [];
  const kept: Array<KeptBranch> = [];
  const ignored: Array<string> = [];

  for (const branch of git.branches.items) {
    const { name, tip } = branch;
    const worktree = options.inOtherWorktrees.get(name);

    if (options.ignoredBranches.includes(name)) {
      ignored.push(name);
    } else if (name === current) {
      kept.push({ name, reason: "Checked out here. Switch to another branch first." });
    } else if (worktree !== undefined) {
      kept.push({
        name,
        reason: `Checked out in the worktree at ${worktree}. Switch it to another branch, or remove it, first.`,
      });
    } else if (tip === null) {
      kept.push({
        name,
        reason: "The machine's agent didn't report its commits. Update FleetFrog on it first.",
      });
    } else {
      candidates.push({
        name,
        tip,
        standing: branchStanding({ ...branch, tip }, merged),
        isDefault: name === defaultBranch,
      });
    }
  }

  return { candidates, kept, ignored };
}

export function isPreselected(candidate: TidyCandidate): boolean {
  const { standing } = candidate;

  return (
    (standing._tag === "Merged" || standing._tag === "MergedPullRequest") && !candidate.isDefault
  );
}

export { branchesInOtherWorktrees } from "@fleetfrog/protocol/domain/switchEligibility";
