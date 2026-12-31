import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  laptop,
  desktop,
  testCheckout,
  testFleet,
  testMachine,
} from "@fleetfrog/protocol/domain/testFleet";

import { pullRequestPage, pullRequestStatus } from "./pullRequestPage.ts";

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

const copy = (
  pullRequests: ReadonlyArray<PullRequest>,
  minutes: number,
  unmatchedPullRequests?: ReadonlyArray<PullRequest>,
): Checkout => ({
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
    ...(unmatchedPullRequests && { unmatchedPullRequests }),
    mergedPullRequests: [],
    checkedAt: DateTime.add(now, { minutes }),
  },
});

function pageFromAgents(
  fleet: ReturnType<typeof buildFleet>,
  allowed = new Set(["remote:github.com/orchard/pump"]),
  machine: typeof laptop | null = null,
) {
  return pullRequestPage(
    fleet,
    { filter: "personal", page: 0, machine, query: "", repositories: null },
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
    { demo: false, allowed },
  );
}

test("pull request filters run before paging and the total includes every match", () => {
  const pulls = Array.from({ length: 256 }, (_, i) => pull(256 - i));
  const fleet = buildFleet(testFleet([testMachine(laptop), [copy(pulls, 0)]]));

  const read = (page: number, query = "") =>
    pullRequestPage(
      fleet,
      { filter: "all", page, machine: null, query, repositories: null },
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
      { demo: false, include: (row) => row.number % 2 === 0 },
    );

  const pages = [read(0), read(1), read(2), read(3)];
  const match = read(0, "Orchard/Pump #16");

  assert(!pages[0]?.rows.some(({ number }) => number === 16));
  assert.equal(match.total, 1);
  assert.equal(match.rows[0]?.number, 16);
  assert.equal(read(0, "orchard/pump #17").total, 0);

  assert.deepEqual(
    pages.map(({ rows }) => rows.length),
    [50, 50, 28, 0],
  );
  assert(pages.every(({ total }) => total === 128));
  assert.deepEqual(
    pages.flatMap(({ rows }) => rows.map((row) => row.number)).toSorted((a, b) => a - b),
    Array.from({ length: 128 }, (_, i) => (i + 1) * 2),
  );
});

test("an old machine reading on an ignored repo does not trigger a GitHub limit warning", () => {
  const fleet = buildFleet(testFleet([testMachine(laptop), [copy([pull(1)], -60)]]));
  const owner = GithubOwner.make("orchard");

  const result = pullRequestPage(
    fleet,
    { filter: "all", page: 0, machine: null, query: "", repositories: null },
    null,
    {
      connections: [{ owner: GithubOwner.make("bee"), token: "github_pat_bee", login: "gardener" }],
      ignored: [owner],
    },
    {
      repositories: new Map(),
      checkedAt: now,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: true,
    },
    now,
    { demo: false },
  );

  assert.equal(result.stale, 1);
  assert.equal(result.limited, false);
  assert.equal(result.oldestStaleAt, undefined);
});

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

test("the latest agent details stay visible with an older branch match", () => {
  const old = pull(4);
  const latest = { ...old, title: "Replace valve", draft: true };

  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([old], -5)]],
      [testMachine(desktop), [copy([], -2, [latest, pull(5)])]],
    ),
  );

  const summary = { number: 4, title: "Replace valve", draft: true, copies: [{ machine: laptop }] };
  assert.match(pageFromAgents(fleet).rows, [{ number: 5 }, summary]);
  assert.match(pageFromAgents(fleet, undefined, laptop).rows, [summary]);
});

function pageWithHead(
  fleet: ReturnType<typeof buildFleet>,
  {
    renamedTo,
    allowed,
    selected,
    query = "",
    restrictedDraft,
  }: {
    renamedTo?: string;
    allowed?: ReadonlySet<string>;
    selected?: ReadonlyArray<RepositoryKey>;
    query?: string;
    restrictedDraft?: boolean;
  } = {},
) {
  const key = RepositoryKey.make(`remote:github.com/${path}`);
  const owner = GithubOwner.make("orchard");
  const token = "github_pat_orchard";
  const onlyOwn = restrictedDraft !== undefined;
  const request = { ...pull(2, renamedTo), draft: restrictedDraft ?? false };

  return pullRequestPage(
    fleet,
    { filter: "all", page: 0, machine: null, query, repositories: selected ?? null },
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
              readAt: now,
              onlyOwn,
              pullRequests: onlyOwn ? [] : [request],
              ...(renamedTo && { renamedTo }),
            },
            details: {
              incomplete: false,
              restricted: onlyOwn ? [request] : [],
              repositoryId: "pump",
              partial: false,
              byNumber: new Map([
                [
                  2,
                  {
                    draft: request.draft,
                    author: null,
                    authorId: undefined,
                    requestedUserIds: [],
                    reviewers: {
                      approved: [],
                      changesRequested: [],
                      awaitingReview: [],
                      partial: false,
                    },
                    comments: null,
                    canConfirmMerge: true,
                    path: renamedTo ?? path,
                    branch: "main",
                    sha: "tip",
                    checks: null,
                    reviewDecision: null,
                    mergeStateStatus: request.draft ? "DRAFT" : "CLEAN",
                    additions: undefined,
                    deletions: undefined,
                    createdAt: undefined,
                    updatedAt: undefined,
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
    { demo: false, allowed },
  );
}

test("a transfer names only the old repo, within the caller's scope and filters", () => {
  const fleet = buildFleet(
    testFleet([
      testMachine(laptop),
      [{ ...copy([pull(1, "other/pump")], -5), githubTransferred: true }],
    ]),
  );

  const page = pageFromAgents(fleet);
  assert.deepEqual(page.rows, []);
  assert.deepEqual(page.transferred, [path]);
  assert.equal(pageFromAgents(fleet, new Set()).transferred, undefined);
  assert.equal(pageFromAgents(fleet, undefined, desktop).transferred, undefined);
  assert.equal(pageWithHead(fleet, { selected: [] }).transferred, undefined);
});

test("the newest draft flag wins when a checkout reveals a pull request outside the hub's own list", () => {
  for (const restrictedDraft of [true, false]) {
    const machine = { ...pull(2), draft: !restrictedDraft };

    const row = (minutes: number) =>
      pageWithHead(buildFleet(testFleet([testMachine(laptop), [copy([machine], minutes)]])), {
        restrictedDraft,
      }).rows[0];

    assert.match(row(-1), { draft: restrictedDraft, status: restrictedDraft ? "draft" : "ready" });
    assert.equal(row(1)?.draft, machine.draft);
  }
});

test("without a hub connection, the newest applicable agent reading adds PRs without a local branch", () => {
  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([pull(2)], -5, [pull(6)])]],
      [testMachine(desktop), [copy([], -2, [pull(9), pull(2), pull(88, "elsewhere/pump")])]],
    ),
  );

  assert.deepEqual(
    pageFromAgents(fleet).rows.map(({ number, copies }) => [
      number,
      copies.map(({ machine }) => machine),
    ]),
    [
      [9, []],
      [2, [laptop]],
    ],
  );
  assert.deepEqual(
    pageFromAgents(fleet, undefined, laptop).rows.map(({ number }) => number),
    [6, 2],
  );
  assert.equal(pageFromAgents(fleet, new Set()).total, 0);
  assert.notContains(JSON.stringify(pageWithHead(fleet)), "/pull/9");

  const current = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([], -5, [pull(6)])]],
      [testMachine(desktop), [copy([], -2, [])]],
    ),
  );

  assert.equal(pageFromAgents(current).total, 0);
});

test("an agent reading with no local branches follows a rename within the same GitHub owner", () => {
  const fleet = buildFleet(
    testFleet([testMachine(laptop), [copy([], -2, [pull(9, "orchard/valve")])]]),
  );

  assert.match(pageFromAgents(fleet).rows, [
    { number: 9, url: "https://github.com/orchard/valve/pull/9", copies: [] },
  ]);
  assert.notContains(JSON.stringify(pageWithHead(fleet)), "/pull/9");
});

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

test("a pull request the hub has never read updates the list age without an Actions result", () => {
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
  assert.equal(result.rows[0]?.actions, undefined);
  assert.deepEqual(result.latestReadAt, DateTime.add(now, { minutes: -1 }));
});

test("a rename combines visible branches once, keeping project grants and links on their own keys", () => {
  const next = "orchard/valve";
  const oldKey = RepositoryKey.make("remote:github.com/orchard/pump");
  const nextKey = RepositoryKey.make("remote:github.com/orchard/valve");
  const clone = copy([pull(2)], -1);
  assert(clone.status._tag === "Read");

  const original = {
    ...clone,
    status: {
      _tag: "Read" as const,
      git: {
        ...clone.status.git,
        lastCommit: { sha: "tip", subject: "Replace valve", committedAt: now },
      },
    },
  };

  const renamed = {
    ...copy([pull(2, next)], -2),
    identity: { _tag: "Remote" as const, host: "github.com", path: next },
  };

  const fleet = buildFleet(
    testFleet([testMachine(laptop), [original]], [testMachine(desktop), [renamed]]),
  );

  const both = pageWithHead(fleet, { renamedTo: next, selected: [nextKey] });
  assert.equal(both.total, 1);
  assert.equal(both.rows[0]?.repository, nextKey);
  assert.deepEqual(
    both.rows[0]?.copies
      .toSorted((a, b) => a.repository.localeCompare(b.repository))
      .map((c) => [c.repository, c.machine, c.matches]),
    [
      [oldKey, laptop, true],
      [nextKey, desktop, null],
    ],
  );
  const limited = pageWithHead(fleet, { renamedTo: next, allowed: new Set([oldKey]) });
  assert.deepEqual(
    limited.rows.map((row) => [row.url, row.copies.map((c) => c.machine)]),
    [["https://github.com/orchard/valve/pull/2", [laptop]]],
  );
  assert.equal(
    pageWithHead(fleet, { renamedTo: next, allowed: new Set([oldKey]), selected: [nextKey] }).total,
    0,
  );
});

test("other repos' agent readings cannot replace an open pull request or mark it merged", () => {
  const other = copy([pull(2, "elsewhere/pump")], 2);
  assert(other.github);

  const wrong = {
    ...other,
    github: { ...other.github, mergedPullRequests: [{ ...pull(1, "elsewhere/pump"), sha: "tip" }] },
  };

  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([pull(1), pull(2)], -1)]],
      [testMachine(desktop), [wrong]],
    ),
  );

  assert.deepEqual(
    pageFromAgents(fleet).rows.map((row) => row.number),
    [2, 1],
  );
});

test("agent-only pulls match both confirmed names when filtering by branch and searching by label", () => {
  const next = "orchard/valve";
  const original = copy([pull(7)], 1);

  const newer = {
    ...copy([pull(7, next)], 2),
    identity: { _tag: "Remote" as const, host: "github.com", path: next },
  };

  const fleet = buildFleet(
    testFleet([testMachine(laptop), [original]], [testMachine(desktop), [newer]]),
  );

  const labelled = {
    ...fleet,
    repositories: fleet.repositories.map((repo) => ({ ...repo, label: "github.com/orchard/pump" })),
  };

  assert.equal(
    pageWithHead(labelled, { renamedTo: next, query: "github.com/orchard/pump" }).total,
    2,
  );
  const row = pageWithHead(fleet, { renamedTo: next }).rows.find(({ number }) => number === 7);
  assert.deepEqual(new Set(row?.copies.map(({ machine }) => machine)), new Set([laptop, desktop]));
});

test("a confirmed rename still matches a machine pull when the hub cannot read the list", () => {
  const renamedTo = "orchard/valve";
  const key = RepositoryKey.make("remote:github.com/orchard/pump");
  const owner = GithubOwner.make("orchard");
  const token = "github_pat_orchard";

  const fleet = buildFleet(
    testFleet(
      [testMachine(laptop), [copy([pull(7, renamedTo)], 1)]],
      [
        testMachine(desktop),
        [
          {
            ...copy([pull(8, renamedTo)], 2),
            identity: { _tag: "Remote", host: "github.com", path: renamedTo },
          },
        ],
      ],
    ),
  );

  const page = pullRequestPage(
    fleet,
    { filter: "all", page: 0, machine: null, query: "", repositories: null },
    null,
    { connections: [{ owner, token, login: "gardener" }], ignored: [] },
    {
      repositories: new Map([
        [key, { owner, path, token, readable: false, renamedTo, pullRequests: null }],
      ]),
      checkedAt: now,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    now,
    { demo: false, allowed: new Set([key]) },
  );

  assert.deepEqual(
    page.rows.map(({ url, copies }) => [url, copies.map(({ machine }) => machine)]),
    [[pull(7, renamedTo).url, [laptop]]],
  );
  assert.equal(page.unavailable, 1);
});

test("a machine alone can follow a rename within the project's original grant", () => {
  const next = "orchard/valve";
  const key = RepositoryKey.make("remote:github.com/orchard/pump");
  const original = copy([pull(7, next)], 1);

  const updated = {
    ...copy([pull(7, next), pull(8, next)], 2),
    identity: { _tag: "Remote" as const, host: "github.com", path: next },
  };

  const fleet = buildFleet(
    testFleet([testMachine(laptop), [original]], [testMachine(desktop), [updated]]),
  );

  const scoped = pageFromAgents(fleet);
  assert.equal(scoped.total, 1);
  const row = scoped.rows[0];
  assert.equal(row?.url, pull(7, next).url);
  assert.equal(row?.repository, key);
  assert.deepEqual(
    row?.copies.map(({ machine, repository, path: folder }) => [machine, repository, folder]),
    [[laptop, key, "/pump"]],
  );
  const all = pageFromAgents(fleet, new Set([key, `remote:github.com/${next}`]));
  assert.deepEqual(
    all.rows.map(({ number }) => number),
    [8, 7],
  );
  assert.deepEqual(
    new Set(all.rows.find(({ number }) => number === 7)?.copies.map(({ machine }) => machine)),
    new Set([laptop, desktop]),
  );
});

test("only a current clean GitHub merge state with no outstanding review is ready", () => {
  const ready = {
    draft: false,
    section: "opened" as const,
    stale: false,
    checks: "SUCCESS",
    reviewDecision: "APPROVED",
    mergeStateStatus: "CLEAN",
  };

  assert.equal(pullRequestStatus(ready), "ready");
  assert.equal(pullRequestStatus({ ...ready, reviewDecision: null, checks: null }), "ready");
  assert.equal(pullRequestStatus({ ...ready, mergeStateStatus: null }), "approved");
  assert.equal(pullRequestStatus({ ...ready, mergeStateStatus: "UNKNOWN" }), "approved");
  assert.equal(pullRequestStatus({ ...ready, mergeStateStatus: "DIRTY" }), "conflicts");
  assert.equal(pullRequestStatus({ ...ready, mergeStateStatus: "BLOCKED" }), "blocked");
  assert.equal(
    pullRequestStatus({ ...ready, reviewDecision: "REVIEW_REQUIRED" }),
    "awaiting-review",
  );
  assert.equal(
    pullRequestStatus({ ...ready, reviewDecision: "CHANGES_REQUESTED" }),
    "changes-requested",
  );
  assert.equal(pullRequestStatus({ ...ready, checks: "FAILURE" }), "approved");
  assert.equal(pullRequestStatus({ ...ready, stale: true }), "approved");
  assert.equal(pullRequestStatus({ ...ready, draft: true }), "draft");
});
