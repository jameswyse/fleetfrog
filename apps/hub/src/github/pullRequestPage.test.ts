import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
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

test("a present worktree awaiting its first scan is not a parked branch in the main folder", () => {
  const checkout = copy([pull(2)], -1);
  assert(checkout.status._tag === "Read");

  const failed: Checkout = {
    ...testCheckout("/pump-main", checkout.identity),
    worktree: { _tag: "Linked", mainPath: "/pump" },
  };

  for (const extra of [[], [failed]]) {
    const fleet = buildFleet(
      testFleet([
        testMachine(laptop),
        [
          ...extra,
          {
            ...checkout,
            status: {
              _tag: "Read",
              git: {
                ...checkout.status.git,
                head: { _tag: "Branch", name: "release", upstream: null },
                branches: { items: [{ name: "main", upstream: null, tip: null }], total: 1 },
                worktrees: [{ branch: "main", path: "/pump-main", state: "Present" }],
              },
            },
          },
        ],
      ]),
    );

    const key = fleet.repositories[0]?.key;
    assert(key);
    const owner = GithubOwner.make("orchard");
    const token = "github_pat_orchard";

    const result = pullRequestPage(
      fleet,
      { filter: "all", page: 0, machine: null, query: "", repositories: null },
      null,
      { connections: [{ owner, token, login: "gardener" }], ignored: [] },
      {
        repositories: new Map([
          [
            key,
            {
              owner,
              path,
              token,
              readable: true,
              pullRequests: { key, readAt: now, onlyOwn: false, pullRequests: [pull(2)] },
              details: {
                incomplete: false,
                restricted: [],
                partial: false,
                byNumber: new Map([
                  [
                    2,
                    {
                      author: null,
                      authorId: undefined,
                      reviewers: [],
                      path,
                      branch: "main",
                      sha: "tip",
                      checks: null,
                    },
                  ],
                ]),
              },
            },
          ],
        ]),
        checkedAt: now,
        tokenExpiries: [],
        rejected: [],
        failure: null,
        nearLimit: false,
      },
      now,
      { demo: false },
    );

    assert.deepEqual(
      result.rows[0]?.copies.map((item) => [item.path, item.parked]),
      [["/pump-main", false]],
    );
  }
});

test("a newly discovered machine request updates the list age after an older empty hub reading", () => {
  const fleet = buildFleet(testFleet([testMachine(laptop), [copy([pull(5)], -1)]]));
  const key = fleet.repositories[0]?.key;
  assert(key);
  const owner = GithubOwner.make("orchard");
  const token = "github_pat_orchard";

  const result = pullRequestPage(
    fleet,
    { filter: "all", page: 0, machine: null, query: "", repositories: null },
    null,
    { connections: [{ owner, token, login: "gardener" }], ignored: [] },
    {
      repositories: new Map([
        [
          key,
          {
            owner,
            path,
            token,
            readable: true,
            pullRequests: {
              key,
              readAt: DateTime.add(now, { minutes: -90 }),
              onlyOwn: false,
              pullRequests: [],
            },
          },
        ],
      ]),
      checkedAt: null,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    now,
    { demo: false },
  );

  assert.equal(result.rows[0]?.stale, false);
  assert.deepEqual(result.latestReadAt, DateTime.add(now, { minutes: -1 }));
});
