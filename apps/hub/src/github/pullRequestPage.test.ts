import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import {
  laptop,
  desktop,
  testCheckout,
  testFleet,
  testMachine,
} from "@fleetfrog/protocol/domain/testFleet";

import { pullRequestPage } from "./pullRequestPage.ts";

import type { Checkout, PullRequest } from "@fleetfrog/protocol/domain/checkout";

const path = "orchard/pump";
const now = DateTime.makeUnsafe("2026-01-02T00:00:00Z");

const pull = (number: number, repo = path) => ({
  number,
  title: "Repair valve",
  url: `https://github.com/${repo}/pull/${number}`,
  branch: "main",
  draft: false,
});

const none = { items: [], total: 0 };

const copy = (pullRequests: ReadonlyArray<PullRequest>, minutes: number): Checkout => ({
  ...testCheckout("/pump", { _tag: "Remote", host: "github.com", path }),
  status: {
    _tag: "Read",
    git: {
      head: { _tag: "Branch", name: "main", upstream: null },
      operation: null,
      lastCommit: null,
      changed: none,
      untracked: none,
      stashes: none,
      branches: none,
      defaultBranch: "main",
      deletedBranches: none,
      droppedStashes: none,
      worktrees: [],
      lastFetchedAt: null,
    },
  },
  github: {
    defaultBranch: "main",
    remoteSha: "a",
    trackingSha: null,
    pullRequests,
    mergedPullRequests: [],
    checkedAt: DateTime.add(now, { minutes }),
  },
});

test("checkout readings keep their original branch matches and exclude transferred requests", () => {
  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([pull(1), pull(4)], -5)]],
      [testMachine(desktop), [copy([pull(2), pull(4), pull(3, "elsewhere/pump")], -2)]],
    ),
  );

  const result = pullRequestPage(
    fleet,
    { filter: "personal", page: 0, machine: null, query: "", repositories: null },
    null,
    null,
    {
      repositories: new Map(),
      checkedAt: null,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    now,
    { demo: false, allowed: new Set(["remote:github.com/orchard/pump"]) },
  );

  assert(result.rows.every((row) => row.copies.every(({ branchVerified }) => !branchVerified)));
  assert.deepEqual(
    result.rows.map(({ number, copies }) => [number, copies.map((c) => c.machine)]),
    [
      [4, [laptop, desktop]],
      [2, [desktop]],
      [1, [laptop]],
    ],
  );
});
