import { assert, describe, test } from "ubqtest";

import { switchBlocker } from "./switchEligibility.ts";

import type { Head } from "./checkout.ts";

function status(options: {
  readonly head?: Head;
  readonly changed?: number;
  readonly branches?: ReadonlyArray<string>;
  readonly branchTotal?: number;
}) {
  const branches = options.branches ?? ["main", "feature"];

  return {
    head: options.head ?? { _tag: "Branch", name: "main", upstream: null },
    operation: null,
    lastCommit: null,
    changed: { items: [], total: options.changed ?? 0 },
    untracked: { items: ["notes.txt"], total: 1 },
    stashes: { items: [], total: 0 },
    branches: {
      items: branches.map((name) => ({ name, upstream: null, tip: null })),
      total: options.branchTotal ?? branches.length,
    },
    defaultBranch: null,
    deletedBranches: { items: [], total: 0 },
    droppedStashes: { items: [], total: 0 },
    worktrees: [],
    lastFetchedAt: null,
  };
}

describe("switchBlocker", () => {
  test("allows a switch with changes to stash or from a detached HEAD", () => {
    assert.equal(switchBlocker(status({}), "feature"), null);
    assert.equal(switchBlocker(status({ changed: 2 }), "feature"), null);
    assert.equal(switchBlocker(status({ head: { _tag: "Detached" } }), "main"), null);
  });

  test("stops a switch the developer has to sort out first", () => {
    assert.equal(switchBlocker(status({}), "main")?._tag, "AlreadyOnBranch");
    assert.equal(
      switchBlocker({ ...status({}), operation: "rebase" }, "feature")?._tag,
      "OperationInProgress",
    );
  });

  test("rules out a missing branch only when every branch was listed", () => {
    assert.equal(switchBlocker(status({}), "gone")?._tag, "NoSuchBranch");
    assert.equal(switchBlocker(status({ branchTotal: 500 }), "unlisted"), null);
  });
});
