import { conflictedFiles } from "./checkout.ts";

import type { Checkout, Head, MergedPullRequest, Operation, Upstream } from "./checkout.ts";

export type CheckoutSummary = Pick<Checkout, "unavailable"> &
  (
    | { readonly _tag: "Unreadable"; readonly message: string }
    | {
        readonly _tag: "Read";
        readonly branch: string;
        readonly changed: number;
        readonly untracked: number;
        readonly stashes: number;
        readonly conflicts: boolean;
        readonly operation: Operation | null;
        readonly ahead: number;
        readonly behind: number;
        readonly upstream: "tracking" | "none" | "gone";
        readonly merged: boolean;
        readonly remoteMoved: boolean;
        readonly hasChanges: boolean;
        readonly outOfSync: boolean;
      }
  );

function trackingState(upstream: Upstream | null) {
  if (upstream === null) {
    return "none";
  }

  return upstream.gone ? "gone" : "tracking";
}

export function commitsToSync(head: Head) {
  if (head._tag === "Detached") {
    return { ahead: head.unpushedCommits ?? 0, behind: 0 };
  }

  const upstream = head._tag === "Branch" ? head.upstream : null;

  return { ahead: upstream?.ahead ?? 0, behind: upstream?.behind ?? 0 };
}

export type MergeProof =
  | { readonly _tag: "PullRequest"; readonly pullRequest: MergedPullRequest }
  | { readonly _tag: "DefaultBranch" };

export function mergeProof(checkout: Checkout): MergeProof | null {
  if (checkout.status._tag !== "Read") {
    return null;
  }

  const { git } = checkout.status;
  const { head, lastCommit } = git;
  const defaultBranch = git.defaultBranch ?? checkout.github?.defaultBranch ?? null;

  if (head._tag !== "Branch" || head.name === defaultBranch || lastCommit === null) {
    return null;
  }

  const pullRequest = checkout.github?.mergedPullRequests.find(
    ({ branch, sha }) => branch === head.name && sha === lastCommit.sha,
  );

  if (pullRequest !== undefined) {
    return { _tag: "PullRequest", pullRequest };
  }

  const tip = git.branches.items.find(({ name }) => name === head.name)?.tip ?? null;

  return tip?.merged === true && head.upstream?.gone === true ? { _tag: "DefaultBranch" } : null;
}

export function summariseCheckout(checkout: Checkout): CheckoutSummary {
  if (checkout.status._tag === "Failed") {
    return {
      ...(checkout.unavailable && { unavailable: checkout.unavailable }),
      _tag: "Unreadable",
      message: checkout.status.message,
    };
  }

  const { git } = checkout.status;
  const { head } = git;
  const upstream = head._tag === "Branch" ? head.upstream : null;

  const branch =
    head._tag === "Detached"
      ? `detached at ${git.lastCommit?.sha.slice(0, 7) ?? "unknown"}`
      : head.name;

  const remoteMoved =
    checkout.github !== null &&
    checkout.github.trackingSha !== null &&
    checkout.github.remoteSha !== checkout.github.trackingSha;

  const { ahead, behind } = commitsToSync(head);
  const changed = git.changed.total;
  const untracked = git.untracked.total;
  const stashes = git.stashes.total;
  const upstreamState = trackingState(upstream);
  const merged = mergeProof(checkout) !== null;

  return {
    ...(checkout.unavailable && { unavailable: checkout.unavailable }),
    _tag: "Read",
    branch,
    changed,
    untracked,
    stashes,
    conflicts: conflictedFiles(git) > 0,
    operation: git.operation,
    ahead,
    behind,
    upstream: upstreamState,
    merged,
    remoteMoved,
    hasChanges: changed + untracked > 0,
    outOfSync: ahead + behind > 0 || (upstreamState === "gone" && !merged) || remoteMoved,
  };
}

export function problemOf(summaries: ReadonlyArray<CheckoutSummary>) {
  if (summaries.some(({ unavailable }) => unavailable)) {
    return "Unavailable";
  }

  if (summaries.some(({ _tag }) => _tag === "Unreadable")) {
    return "Unreadable";
  }

  const read = summaries.filter(
    (summary): summary is Extract<CheckoutSummary, { _tag: "Read" }> => summary._tag === "Read",
  );

  if (read.some(({ conflicts }) => conflicts)) {
    return "Conflicts";
  }

  if (read.some(({ operation }) => operation !== null)) {
    return "Operation";
  }

  return read.some(({ upstream, merged }) => upstream === "gone" && !merged)
    ? "UpstreamGone"
    : null;
}
