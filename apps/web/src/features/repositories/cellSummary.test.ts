import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { githubSummary, summariseCell } from "./cellSummary.ts";

import type { Checkout, GitStatus, MergedPullRequest } from "@fleetfrog/protocol/domain/checkout";

const at = DateTime.makeUnsafe("2026-09-26T00:00:00Z");
const none = { items: [], total: 0 };
const studio = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01");

function entry(
  path: string,
  options: {
    readonly branch: string;
    readonly git?: Partial<GitStatus>;
    readonly main?: string;
    readonly merged?: ReadonlyArray<MergedPullRequest>;
  },
) {
  const checkout: Checkout = {
    path,
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    originUrl: null,
    directoryName: "shop",
    placement: { _tag: "Repositories" },
    worktree:
      options.main === undefined ? { _tag: "Main" } : { _tag: "Linked", mainPath: options.main },
    status: {
      _tag: "Read",
      git: {
        head: {
          _tag: "Branch",
          name: options.branch,
          upstream: { name: `origin/${options.branch}`, ahead: 0, behind: 0, gone: false },
        },
        operation: null,
        lastCommit: null,
        changed: none,
        untracked: none,
        stashes: none,
        branches: none,
        defaultBranch: null,
        deletedBranches: { items: [], total: 0 },
        droppedStashes: { items: [], total: 0 },
        worktrees: [],
        lastFetchedAt: null,
        ...options.git,
      },
    },
    github: {
      defaultBranch: "main",
      remoteSha: "a",
      trackingSha: "a",
      pullRequests: [],
      mergedPullRequests: options.merged ?? [],
      checkedAt: at,
    },
    scannedAt: at,
  };

  return { machineId: studio, checkout };
}

describe("summariseCell", () => {
  test("names the main clone's branch and counts work in every worktree, but stashes once per clone", () => {
    const stashes = { items: [{ index: 0, message: "WIP", sha: null }], total: 1 };

    const cell = summariseCell([
      entry("/p/shop-icons", {
        branch: "icons",
        main: "/p/shop",
        git: {
          changed: { items: [], total: 2 },
          stashes,
          head: {
            _tag: "Branch",
            name: "icons",
            upstream: { name: "origin/icons", ahead: 2, behind: 0, gone: false },
          },
        },
      }),
      entry("/p/shop", {
        branch: "main",
        git: {
          untracked: { items: ["notes.md"], total: 1 },
          stashes,
          branches: { items: [], total: 3 },
          head: {
            _tag: "Branch",
            name: "main",
            upstream: { name: "origin/main", ahead: 1, behind: 4, gone: false },
          },
        },
      }),
    ]);

    assert.match(cell, {
      branch: "main",
      offDefault: false,
      changes: 3,
      stashes: 1,
      ahead: 3,
      behind: 4,
      branches: 3,
      worktrees: 1,
      clones: 1,
      problem: null,
    });
    assert.equal(cell?.primary.checkout.path, "/p/shop");
    assert.deepEqual(
      cell?.entries.map(({ checkout }) => checkout.path),
      ["/p/shop", "/p/shop-icons"],
    );
  });

  test("flags a problem in any worktree and a primary branch other than the default", () => {
    const cell = summariseCell([
      entry("/p/shop", { branch: "feature" }),
      entry("/p/shop-fix", {
        branch: "fix",
        main: "/p/shop",
        git: {
          head: {
            _tag: "Branch",
            name: "fix",
            upstream: { name: "origin/fix", ahead: 0, behind: 0, gone: true },
          },
        },
      }),
    ]);

    assert.match(cell, { branch: "feature", offDefault: true, problem: "UpstreamGone" });
  });

  test("doesn't flag a deleted upstream once the branch's pull request merged", () => {
    const upstream = { name: "origin/fix", ahead: 0, behind: 0, gone: true };

    const cell = summariseCell([
      entry("/p/shop", { branch: "main" }),
      entry("/p/shop-fix", {
        branch: "fix",
        main: "/p/shop",
        git: {
          head: { _tag: "Branch", name: "fix", upstream },
          lastCommit: { sha: "f1e2", subject: "Fix", committedAt: at },
        },
        merged: [
          { number: 12, url: "https://github.com/acme/shop/pull/12", branch: "fix", sha: "f1e2" },
        ],
      }),
    ]);

    assert.equal(cell?.problem, null);
  });

  test("has no cell without checkouts", () => {
    assert.equal(summariseCell([]), null);
  });
});

describe("open pull requests across the hub and the machines", () => {
  const key = RepositoryKey.make("remote:github.com/acme/shop");
  const readAt = DateTime.add(at, { minutes: 10 });

  const pull = (number: number, title: string) => ({
    number,
    title,
    url: `https://github.com/acme/shop/pull/${number}`,
    branch: `branch-${number}`,
    draft: false,
  });

  const checked = (minute: number, ...pullRequests: ReadonlyArray<ReturnType<typeof pull>>) => {
    const { machineId, checkout } = entry(`/p/shop-${minute}`, { branch: "main" });

    return {
      machineId,
      checkout: {
        ...checkout,
        github: checkout.github && {
          ...checkout.github,
          pullRequests,
          checkedAt: DateTime.add(at, { minutes: minute }),
        },
      },
    };
  };

  const shown = (
    byHub: ReadonlyArray<ReturnType<typeof pull>> | null,
    ...checkouts: ReadonlyArray<ReturnType<typeof checked>>
  ) =>
    githubSummary(
      { pullRequests: byHub === null ? [] : [{ key, pullRequests: byHub, readAt }] },
      {
        key,
        name: "shop",
        label: "shop",
        identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
        checkouts,
      },
    ).pullRequests.map(({ number, title }) => `${number} ${title}`);

  test("a pull request both know shows once, as whoever looked last saw it", () => {
    assert.deepEqual(
      shown(
        [pull(3, "Hub"), pull(4, "Hub")],
        checked(5, pull(3, "Old")),
        checked(15, pull(4, "New")),
      ),
      ["4 New", "3 Hub"],
    );
  });

  test("one that closed since a machine looked is gone, and one opened since the hub looked shows", () => {
    assert.deepEqual(shown([], checked(5, pull(1, "Closed")), checked(15, pull(2, "Opened"))), [
      "2 Opened",
    ]);
  });

  test("without the hub, what the machines found shows as before", () => {
    assert.deepEqual(shown(null, checked(5, pull(1, "Early")), checked(15, pull(1, "Late"))), [
      "1 Late",
    ]);
  });
});
