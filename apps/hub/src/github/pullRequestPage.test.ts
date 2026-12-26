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

function pageFromAgents(fleet: ReturnType<typeof buildFleet>) {
  return pullRequestPage(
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
}

test("checkout readings keep their original branch matches and exclude transferred requests", () => {
  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([pull(1), pull(4)], -5)]],
      [testMachine(desktop), [copy([pull(2), pull(4), pull(3, "elsewhere/pump")], -2)]],
    ),
  );

  const result = pageFromAgents(fleet);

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

function pageWithHead(fleet: ReturnType<typeof buildFleet>) {
  const key = fleet.repositories[0]?.key;
  assert(key);
  const owner = GithubOwner.make("orchard");
  const token = "github_pat_orchard";

  return pullRequestPage(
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
}

test("an unavailable checkout keeps its branch but its last commit cannot confirm GitHub checks", () => {
  const checkout = copy([pull(2)], -1);
  assert(checkout.status._tag === "Read");

  const known: Checkout = {
    ...checkout,
    status: {
      _tag: "Read",
      git: {
        ...checkout.status.git,
        lastCommit: { sha: "tip", subject: "Repair", committedAt: now },
      },
    },
  };

  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [{ ...known, unavailable: true }]],
      [testMachine(desktop), [known]],
    ),
  );

  const result = pageWithHead(fleet);
  assert.deepEqual(
    result.rows[0]?.copies.map((item) => [item.machine, item.unavailable, item.matches]),
    [
      [laptop, true, null],
      [desktop, undefined, true],
    ],
  );
});

test("an unavailable or unscanned worktree is not a parked branch in the main folder", () => {
  const checkout = copy([pull(2)], -1);
  assert(checkout.status._tag === "Read");

  const failed: Checkout = {
    ...testCheckout("/pump-main", checkout.identity),
    worktree: { _tag: "Linked", mainPath: "/pump" },
  };

  const unavailable: Checkout = {
    ...failed,
    unavailable: true,
    scannedAt: DateTime.add(now, { minutes: -30 }),
  };

  for (const [state, extra] of [
    ["Present", []],
    ["Present", [failed]],
    ["Missing", [unavailable]],
    ["Broken", [unavailable]],
    ["Present", [unavailable]],
    [null, [unavailable]],
    [null, []],
  ] as const) {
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
                branches: {
                  items: [
                    {
                      name: "main",
                      upstream: null,
                      tip: {
                        sha: "tip",
                        subject: "Repair",
                        committedAt: now,
                        merged: false,
                        pushed: true,
                        localCommits: 0,
                      },
                    },
                  ],
                  total: 1,
                },
                worktrees: state ? [{ branch: "main", path: "/pump-main", state }] : [],
              },
            },
          },
        ],
      ]),
    );

    for (const result of [pageWithHead(fleet), pageFromAgents(fleet)]) {
      const copies = result.rows[0]?.copies;

      if (state === null) {
        const candidate = copies?.[0];
        assert(candidate);
        assert.equal(candidate.path, "/pump");
        assert.equal(candidate.parked, extra.length ? null : true);
        assert.equal(candidate.matches, !extra.length && candidate.branchVerified ? true : null);
        continue;
      }

      assert.deepEqual(
        copies?.map((item) => [item.path, item.parked, item.unavailable]),
        [["/pump-main", false, extra[0]?.unavailable]],
      );

      if (extra[0]?.unavailable) {
        assert.equal(copies?.[0]?.awaitingScan, false);
        assert.equal(copies?.[0]?.matches, null);
        assert.equal(copies?.[0]?.scannedAt, unavailable.scannedAt);
      }
    }
  }
});

test("an agent reading identifies an unavailable branch in its own clone even if the worktree predates the request", () => {
  const checkout = copy([pull(2)], -1);
  assert(checkout.status._tag === "Read");

  const older: Checkout = {
    ...copy([], -30),
    path: "/pump-main",
    worktree: { _tag: "Linked", mainPath: "/pump" },
    unavailable: true,
  };

  const main: Checkout = {
    ...checkout,
    status: {
      _tag: "Read",
      git: {
        ...checkout.status.git,
        head: { _tag: "Branch", name: "release", upstream: null },
        branches: { items: [{ name: "main", upstream: null, tip: null }], total: 1 },
      },
    },
  };

  const fleet = buildFleet(
    testFleet(
      [
        testMachine(laptop),
        [
          main,
          older,
          { ...older, path: "/other-main", worktree: { _tag: "Linked", mainPath: "/other" } },
        ],
      ],
      [testMachine(desktop), [older]],
    ),
  );

  const result = pageFromAgents(fleet);
  assert.deepEqual(
    result.rows[0]?.copies.map((item) => [
      item.machine,
      item.path,
      item.unavailable,
      item.parked,
      item.matches,
    ]),
    [[laptop, "/pump-main", true, false, null]],
  );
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
