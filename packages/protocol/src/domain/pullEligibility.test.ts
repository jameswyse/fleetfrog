import { assert, describe, test } from "ubqtest";

import { pullBlocker } from "./pullEligibility.ts";

import type { GitStatus, Head } from "./checkout.ts";

function status(options: {
  readonly head: Head;
  readonly changed?: number;
  readonly operation?: GitStatus["operation"];
}) {
  return {
    head: options.head,
    operation: options.operation ?? null,
    lastCommit: null,
    changed: { items: [], total: options.changed ?? 0 },
    untracked: { items: ["notes.txt"], total: 1 },
    stashes: { items: [], total: 0 },
    branches: { items: [], total: 0 },
    defaultBranch: null,
    deletedBranches: { items: [], total: 0 },
    droppedStashes: { items: [], total: 0 },
    worktrees: [],
    lastFetchedAt: null,
  };
}

const tracking = (ahead: number, behind: number, gone = false) =>
  ({
    _tag: "Branch",
    name: "main",
    upstream: { name: "origin/main", ahead, behind, gone },
  }) satisfies Head;

describe("pullBlocker", () => {
  test("allows a clean branch with nothing to push, even with untracked files", () => {
    assert.equal(pullBlocker(status({ head: tracking(0, 3) })), null);
    assert.equal(pullBlocker(status({ head: tracking(0, 0) })), null);
  });

  test("skips anything a fast-forward could not safely update", () => {
    const reason = (git: GitStatus) => pullBlocker(git)?._tag;

    assert.equal(reason(status({ head: { _tag: "Detached" } })), "Detached");
    assert.equal(reason(status({ head: { _tag: "Unborn", name: "main" } })), "NoCommits");
    assert.equal(
      reason(status({ head: { _tag: "Branch", name: "main", upstream: null } })),
      "NoUpstream",
    );
    assert.equal(reason(status({ head: tracking(0, 1, true) })), "UpstreamGone");
    assert.equal(
      reason(status({ head: tracking(0, 1), operation: "rebase" })),
      "OperationInProgress",
    );
    assert.deepEqual(pullBlocker(status({ head: tracking(0, 1), changed: 2 })), {
      _tag: "UncommittedChanges",
      files: 2,
    });
    assert.deepEqual(pullBlocker(status({ head: tracking(1, 1) })), {
      _tag: "UnpushedCommits",
      commits: 1,
    });
  });
});
