import { Duration } from "effect";
import { assert, describe, test } from "ubqtest";

import { localBranchNames, retryDelay } from "./githubReader.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";

describe("retryDelay", () => {
  test("retries less often after each failure, up to the interval", () => {
    const interval = Duration.seconds(900);

    const delays = [1, 2, 3, 4, 5, 6].map((failures) =>
      Duration.toSeconds(retryDelay(failures, interval)),
    );

    assert.deepEqual(delays, [60, 120, 240, 480, 900, 900]);
    assert.equal(Duration.toSeconds(retryDelay(40, interval)), 900);
    assert.equal(Duration.toSeconds(retryDelay(1, Duration.zero)), 0);
  });
});

describe("localBranchNames", () => {
  const none = { items: [], total: 0 };

  const status = (head: GitStatus["head"]) => ({
    head,
    operation: null,
    lastCommit: null,
    changed: none,
    untracked: none,
    stashes: none,
    branches: {
      items: [{ name: "main", upstream: null, tip: null }],
      total: 300,
    },
    defaultBranch: "main",
    deletedBranches: none,
    droppedStashes: none,
    worktrees: [],
    lastFetchedAt: null,
  });

  test("adds the checked-out branch when the branch list was cut short before it", () => {
    const late = localBranchNames(status({ _tag: "Branch", name: "zz/late", upstream: null }));

    assert.equal(late.length, 2);
    assert.deepEqual(new Set(late), new Set(["main", "zz/late"]));
    assert.deepEqual(localBranchNames(status({ _tag: "Branch", name: "main", upstream: null })), [
      "main",
    ]);
    assert.deepEqual(localBranchNames(status({ _tag: "Detached" })), ["main"]);
  });
});
