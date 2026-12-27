import { SkipReason } from "./action.ts";
import { clonePath } from "./checkout.ts";

import type { Checkout, GitStatus } from "./checkout.ts";
import type { Machine, Repository } from "./fleet.ts";

export function untrackedReplacements(git: GitStatus) {
  const putBack = new Set(git.changed.items.map(({ path, originalPath }) => originalPath ?? path));

  return git.untracked.items.filter((name) => putBack.has(name));
}

export function switchBlocker(git: GitStatus, branch: string): SkipReason | null {
  const { head } = git;

  if (git.operation !== null) {
    return SkipReason.cases.OperationInProgress.make({ operation: git.operation });
  }

  if (head._tag !== "Detached" && head.name === branch) {
    return SkipReason.cases.AlreadyOnBranch.make({});
  }

  const listed = git.branches.items.some(({ name }) => name === branch);

  return !listed && git.branches.items.length === git.branches.total
    ? SkipReason.cases.NoSuchBranch.make({})
    : null;
}

export function branchesInOtherWorktrees({
  repository,
  machineId,
  checkout,
}: {
  readonly repository: Repository;
  readonly machineId: Machine["id"];
  readonly checkout: Checkout;
}): ReadonlyMap<string, string> {
  const clone = repository.checkouts.filter(
    (entry) => entry.machineId === machineId && clonePath(entry.checkout) === clonePath(checkout),
  );

  const read = clone
    .filter((entry) => entry.checkout.path !== checkout.path)
    .flatMap<readonly [string, string]>(({ checkout: other }) =>
      other.status._tag === "Read" && other.status.git.head._tag === "Branch"
        ? [[other.status.git.head.name, other.path]]
        : [],
    );

  const listed = clone.flatMap(({ checkout: other }) =>
    other.status._tag === "Read"
      ? other.status.git.worktrees
          .filter(({ path }) => path !== checkout.path)
          .flatMap(({ branch, path }) => (branch === null ? [] : [[branch, path] as const]))
      : [],
  );

  return new Map([...listed, ...read]);
}
