import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import {
  desktop,
  laptop,
  testCheckout,
  testFleet,
  testMachine,
} from "@fleetfrog/protocol/domain/testFleet";

import { localWork } from "./localWork.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";

const at = DateTime.makeUnsafe("2026-10-03T12:00:00Z");
const none = { items: [], total: 0 };
const upstream = { name: "origin/main", ahead: 0, behind: 0, gone: false };
const base = testCheckout("/shop", { _tag: "Remote", host: "example.test", path: "team/shop" });
const input = { query: "", filter: null, machine: null, repositories: null, page: 0 };

const machine = {
  ...testMachine(laptop),
  lastDiscoveryAt: at,
  lastStatusAt: at,
  connection: {
    _tag: "Online",
    since: at,
    capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
  },
} as const;

function copy(git: Partial<GitStatus>): Checkout {
  return {
    ...base,
    scannedAt: at,
    status: {
      _tag: "Read",
      git: {
        head: { _tag: "Branch", name: "main", upstream },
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
        ...git,
      },
    },
  };
}

test("hidden repos are excluded before counting and paging, and still appear in searches", () => {
  const fleet = buildFleet(testFleet([machine, [copy({ changed: { items: [], total: 3 } })]]));
  const hidden = fleet.repositories.map(({ key }) => key);
  const options = { ...input, hidden };
  const normal = localWork(fleet, options, at, "user");
  assert.deepEqual(normal.rows, []);
  assert.match(normal.counts, { all: 0, changes: 0, hidden: 1 });
  assert.deepEqual(localWork(fleet, { ...options, filter: "changes" }, at, "user").rows, []);
  const original = localWork(fleet, input, at, "user");
  assert.equal(original.rows.length, 1);
  assert.deepEqual(
    localWork(fleet, { ...options, filter: "hidden" }, at, "user").rows,
    original.rows,
  );
  assert.deepEqual(localWork(fleet, { ...options, query: "shop" }, at, "user").rows, original.rows);
});

test("a linked branch combines edits with commits, parked branches stay visible and stashes count once per clone", () => {
  const shared = {
    branches: {
      items: [
        { name: "work", upstream: null, tip: null },
        { name: "parked", upstream: { ...upstream, ahead: 3 }, tip: null },
        { name: "local", upstream: null, tip: null },
      ],
      total: 3,
    },
    stashes: { items: [], total: 2 },
  };

  const main = copy(shared);

  const linked: Checkout = {
    ...copy({
      ...shared,
      head: { _tag: "Branch", name: "work", upstream: { ...upstream, ahead: 2 } },
      untracked: { items: ["new"], total: 1 },
    }),
    path: "/work",
    worktree: { _tag: "Linked", mainPath: main.path },
  };

  const fleet = buildFleet(testFleet([machine, [main, linked]]));
  const page = localWork(fleet, input, at, "admin");
  assert.deepEqual(page.counts, {
    all: 4,
    changes: 1,
    push: 2,
    untracked: 1,
    stashes: 1,
    cleanup: 0,
    hidden: 0,
  });
  assert.deepEqual(page.warnings, []);
  assert.match(
    page.rows.find(({ branch }) => branch === "work"),
    { changes: 1, ahead: 2, path: "/work" },
  );
  assert.match(
    page.rows.find(({ kind }) => kind === "stashes"),
    { branch: null, stashes: 2 },
  );
  assert.match(localWork(fleet, { ...input, query: "PARK", filter: "push" }, at, "admin").rows, [
    { branch: "parked", kind: "parked", ahead: 3 },
  ]);
  assert.equal(localWork(fleet, { ...input, repositories: [] }, at, "admin").rows.length, 0);
});

test("reports incomplete, failed, offline, old and missing scans even without work", () => {
  for (const checkout of [base, copy({ branches: { items: [], total: 1 } })]) {
    const fleet = buildFleet(testFleet([machine, [checkout]], [testMachine(desktop), []]));
    assert.deepEqual(
      localWork(fleet, input, at, "admin")
        .warnings.map(({ reason }) => reason)
        .toSorted(),
      ["offline", "partial"],
    );
  }

  const fleet = buildFleet(testFleet([machine, [copy({})]]));
  assert.match(localWork(fleet, input, DateTime.add(at, { hours: 2 }), "admin").warnings, [
    { reason: "stale" },
  ]);
  assert.match(
    localWork(
      buildFleet(testFleet([{ ...machine, lastDiscoveryAt: null }, []])),
      input,
      at,
      "admin",
    ).warnings,
    [{ reason: "unread" }],
  );
});

test("only the requested page of matching branches leaves the hub", () => {
  const items = Array.from({ length: localWorkPageSize + 1 }, (_, index) => ({
    name: `topic/${index}`,
    upstream: null,
    tip: null,
  }));

  const fleet = buildFleet(
    testFleet([machine, [copy({ branches: { items, total: items.length } })]]),
  );

  const first = localWork(fleet, input, at, "admin");
  const next = localWork(fleet, { ...input, page: 1 }, at, "admin");
  assert.equal(first.rows.length, localWorkPageSize);
  assert.equal(first.counts.all, items.length);
  assert.equal(next.rows.length, 1);
  assert.equal(
    new Set([...first.rows, ...next.rows].map(({ branch }) => branch)).size,
    items.length,
  );
});

test("Clean up lists merged linked worktrees for admins and keeps subsequent edits in Local work", () => {
  const lastCommit = { sha: "f1", subject: "Header", committedAt: at };
  const tip = { ...lastCommit, merged: true, pushed: true, localCommits: 0 };
  const deleted = { ...upstream, name: "origin/header", gone: true };
  const branches = { items: [{ name: "header", upstream: deleted, tip }], total: 1 };
  const main = copy({ branches });

  function worktree(changes: number) {
    const linked: Checkout = {
      ...copy({
        head: { _tag: "Branch", name: "header", upstream: deleted },
        lastCommit,
        branches,
        untracked: { items: [], total: changes },
      }),
      path: "/header",
      worktree: { _tag: "Linked", mainPath: main.path },
    };

    return buildFleet(testFleet([machine, [main, linked]]));
  }

  const cleanup = { ...input, filter: "cleanup" } as const;
  const clean = worktree(0);
  assert.equal(localWork(clean, input, at, "admin").counts.all, 0);
  assert.match(localWork(clean, cleanup, at, "admin").rows, [
    { kind: "cleanup", branch: "header", path: "/header" },
  ]);
  const hidden = clean.repositories.map(({ key }) => key);
  assert.deepEqual(
    localWork(clean, { ...cleanup, hidden }, at, "admin"),
    localWork(clean, cleanup, at, "admin"),
  );
  assert.equal(localWork(clean, cleanup, at, "user").counts.cleanup, 0);
  assert.match(localWork(worktree(1), input, at, "admin").rows, [
    { kind: "checkout", changes: 1, branch: "header" },
  ]);
});

test("the latest edit and newest stash sort ahead of older commits across copies", () => {
  const earlier = DateTime.subtract(at, { days: 1 });
  const oldest = DateTime.subtract(at, { days: 2 });

  const edited = copy({
    untracked: { items: ["notes"], total: 1 },
    lastEditedAt: earlier,
    stashes: {
      items: [
        { index: 0, message: "restored", sha: "aaa", createdAt: oldest },
        { index: 1, message: "new", sha: "bbb", createdAt: at },
      ],
      total: 2,
    },
  });

  const committed = {
    ...copy({
      lastCommit: { sha: "def", subject: "Next", committedAt: oldest },
      head: { _tag: "Branch", name: "review", upstream: { ...upstream, ahead: 1 } },
    }),
    path: "/review",
  };

  const page = localWork(buildFleet(testFleet([machine, [edited, committed]])), input, at, "admin");
  assert.deepEqual(
    page.rows.map(({ branch, workedAt }) => [branch, workedAt]),
    [
      [null, at],
      ["main", earlier],
      ["review", undefined],
    ],
  );
});

test("the latest linked scan can add and remove stashes before the next main scan", () => {
  const stash = { index: 0, message: "keep", sha: "abc", createdAt: at };
  const stashes = { items: [stash], total: 1 };

  for (const present of [true, false]) {
    const main = copy({ stashes: present ? none : stashes });

    const linked: Checkout = {
      ...copy({ stashes: present ? stashes : none }),
      scannedAt: DateTime.add(at, { seconds: 1 }),
      path: "/work",
      worktree: { _tag: "Linked", mainPath: main.path },
    };

    for (const copies of [
      [main, linked],
      [
        { ...main, unavailable: true },
        { ...linked, unavailable: true },
      ],
    ] as const) {
      const page = localWork(buildFleet(testFleet([machine, copies])), input, at, "admin");
      assert.equal(page.counts.stashes, present ? 1 : 0);

      if (present) {
        assert.equal(page.rows.find((row) => row.kind === "stashes")?.path, main.path);
      }
    }
  }
});

test("an older edit doesn't hide a newer commit to push", () => {
  const work = (name: string, days: number) => ({
    ...copy({
      head: { _tag: "Branch", name, upstream: { ...upstream, ahead: 1 } },
      lastCommit: { sha: name, subject: name, committedAt: DateTime.subtract(at, { days }) },
      lastEditedAt: DateTime.subtract(at, { days: 4 - days }),
      untracked: { items: ["notes"], total: 1 },
    }),
    path: "/" + name,
  });

  const fleet = buildFleet(testFleet([machine, [work("a", 1), work("b", 2)]]));

  for (const filter of [null, "push", "changes"] as const) {
    const page = localWork(fleet, { ...input, filter }, at, "admin");
    assert.equal(page.rows[0]?.branch, filter === "changes" ? "b" : "a");
  }
});

test("rescanning older edits and undated stashes leaves the newest commit first", () => {
  const lastCommit = {
    sha: "abc",
    subject: "First",
    committedAt: DateTime.subtract(at, { days: 2 }),
  };

  const recent = {
    ...lastCommit,
    sha: "def",
    subject: "Next",
    committedAt: DateTime.subtract(at, { days: 1 }),
  };

  const old = copy({
    lastCommit,
    untracked: { items: ["edit"], total: 1 },
    stashes: { items: [], total: 1 },
  });

  const next = {
    ...copy({
      lastCommit: recent,
      head: { _tag: "Branch", name: "review", upstream: { ...upstream, ahead: 1 } },
    }),
    path: "/review",
  };

  const page = localWork(buildFleet(testFleet([machine, [old, next]])), input, at, "admin");
  assert.deepEqual(
    page.rows.map(({ branch }) => branch),
    ["review", "main", null],
  );
});

test("an absent worktree folder needs no scan but an unreadable or broken one does", () => {
  for (const state of ["Missing", "Broken", "Present"] as const) {
    const checkout = copy({ worktrees: [{ path: "/work", branch: "work", state }] });
    const fleet = buildFleet(testFleet([machine, [checkout]]));
    const page = localWork(fleet, input, at, "admin");
    assert.deepEqual(
      page.warnings.map(({ reason }) => reason),
      state === "Missing" ? [] : ["partial"],
    );
  }
});

test("a deleted folder leaves the branch's unpushed commits in its clone", () => {
  const branch = { name: "work", tip: null, upstream: { ...upstream, ahead: 2 } };

  const main = copy({
    worktrees: [{ path: "/work", branch: branch.name, state: "Missing" }],
    branches: { items: [branch], total: 1 },
  });

  const page = localWork(buildFleet(testFleet([machine, [main]])), input, at, "admin");
  assert.match(page.rows, [{ branch: "work", path: main.path, ahead: 2 }]);
  assert.deepEqual(page.warnings, []);

  const linked: Checkout = {
    ...copy({
      head: { _tag: "Branch", name: branch.name, upstream: branch.upstream },
      untracked: { items: ["new"], total: 1 },
    }),
    path: "/work",
    worktree: { _tag: "Linked", mainPath: main.path },
  };

  const read = localWork(buildFleet(testFleet([machine, [main, linked]])), input, at, "admin");
  assert.match(read.rows, [{ branch: "work", path: "/work", ahead: 2, changes: 1 }]);
  assert.equal(read.counts.all, 1);
});

test("copies remain distinguishable when search only matches one folder", () => {
  const first = copy({ untracked: { items: ["new"], total: 1 } });
  const second = { ...first, path: "/other/shop" };
  const fleet = buildFleet(testFleet([machine, [first, second]]));
  const page = localWork(fleet, { ...input, query: "/other" }, at, "admin");
  assert.match(page.rows, [{ path: "/other/shop", duplicateBranch: true }]);
});

test("only repeated branch names need a folder when a machine holds multiple clones", () => {
  const edits = { untracked: { items: ["new"], total: 1 } };
  const main = copy(edits);
  const other = { ...main, path: "/other" };

  const topic = {
    ...copy({ ...edits, head: { _tag: "Branch", name: "topic", upstream } }),
    path: "/topic",
  };

  const fleet = buildFleet(testFleet([machine, [main, other, topic]]));
  const page = localWork(fleet, input, at, "admin");
  assert.deepEqual(
    page.rows
      .filter((row) => row.duplicateBranch)
      .map((row) => row.path)
      .toSorted(),
    ["/other", "/shop"],
  );
});

test("an unavailable checkout keeps its edits, commits and last reading in search and counts", () => {
  const checkout = copy({
    head: { _tag: "Branch", name: "main", upstream: { ...upstream, ahead: 3 } },
    untracked: { items: ["notes"], total: 1 },
  });

  const fleet = buildFleet(testFleet([machine, [{ ...checkout, unavailable: true }]]));

  const page = localWork(
    fleet,
    { ...input, filter: "push", query: "shop" },
    DateTime.add(at, { hours: 1 }),
    "admin",
  );

  assert.match(page.counts, { changes: 1, push: 1, cleanup: 0 });
  assert.match(page.rows, [{ changes: 1, ahead: 3, unavailableSinceRead: at }]);
  assert.match(page.warnings, [{ reason: "partial" }]);
});
