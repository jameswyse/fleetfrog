import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { repositoryMatches, summariseCheckout } from "./checkoutSummary.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe("2026-09-26T00:00:00Z");
const none = { items: [], total: 0 };

function checkout(git: Partial<GitStatus>, github: Checkout["github"] = null) {
  return {
    path: "/home/dev/Projects/shop",
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    originUrl: null,
    directoryName: "shop",
    placement: { _tag: "Repositories" },
    worktree: { _tag: "Main" },
    status: {
      _tag: "Read",
      git: {
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 0, gone: false },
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
        ...git,
      },
    },
    github,
    scannedAt: at,
  } satisfies Checkout;
}

function repository(name: string, checkouts: ReadonlyArray<Checkout>) {
  return {
    key: RepositoryKey.make(`remote:github.com/acme/${name}`),
    identity: { _tag: "Remote", host: "github.com", path: `acme/${name}` },
    name,
    label: name,
    checkouts: checkouts.map((entry) => ({
      machineId: MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01"),
      checkout: entry,
    })),
  } satisfies Repository;
}

describe("summariseCheckout", () => {
  test("counts commits that only a detached HEAD holds as commits to push", () => {
    const loose = summariseCheckout(checkout({ head: { _tag: "Detached", unpushedCommits: 2 } }));
    const kept = summariseCheckout(checkout({ head: { _tag: "Detached", unpushedCommits: 0 } }));

    assert.match(loose, { ahead: 2, outOfSync: true });
    assert.match(kept, { ahead: 0, outOfSync: false });
  });

  test("treats a checkout whose GitHub default branch moved past its last fetch as out of sync", () => {
    const summary = summariseCheckout(
      checkout(
        {},
        {
          defaultBranch: "main",
          remoteSha: "b",
          trackingSha: "a",
          pullRequests: [],
          mergedPullRequests: [],
          checkedAt: at,
        },
      ),
    );

    assert.match(summary, {
      _tag: "Read",
      remoteMoved: true,
      outOfSync: true,
      hasChanges: false,
    });
  });

  test("stops counting a deleted upstream as out of sync once the branch's pull request merged", () => {
    const github = {
      defaultBranch: "main",
      remoteSha: "a",
      trackingSha: "a",
      pullRequests: [],
      mergedPullRequests: [
        { number: 12, url: "https://github.com/acme/shop/pull/12", branch: "fix", sha: "f1e2" },
      ],
      checkedAt: at,
    };

    const onFix = (sha: string) =>
      summariseCheckout(
        checkout(
          {
            head: {
              _tag: "Branch",
              name: "fix",
              upstream: { name: "origin/fix", ahead: 0, behind: 0, gone: true },
            },
            lastCommit: { sha, subject: "Fix", committedAt: at },
          },
          github,
        ),
      );

    assert.match(onFix("f1e2"), { upstream: "gone", merged: true, outOfSync: false });
    assert.match(onFix("a-later-commit"), {
      upstream: "gone",
      merged: false,
      outOfSync: true,
    });
  });

  test("flags unmerged files as conflicts", () => {
    const summary = summariseCheckout(
      checkout({
        changed: {
          items: [{ path: "a.ts", originalPath: null, staged: "U", unstaged: "U" }],
          total: 1,
        },
      }),
    );

    assert.match(summary, { conflicts: true, hasChanges: true, outOfSync: false });
  });
});

describe("repositoryMatches", () => {
  const clean = repository("shop", [checkout({})]);

  const behind = repository("api", [
    checkout({
      head: {
        _tag: "Branch",
        name: "main",
        upstream: { name: "origin/main", ahead: 0, behind: 2, gone: false },
      },
    }),
  ]);

  const unreadable = repository("legacy", [
    { ...checkout({}), status: { _tag: "Failed", message: "fatal: not a git repository" } },
  ]);

  test("matches names case-insensitively", () => {
    assert.equal(repositoryMatches({ repository: clean, filter: "all", query: "SHO" }), true);
    assert.equal(repositoryMatches({ repository: clean, filter: "all", query: "api" }), false);
  });

  test("matches a repository by its displayed label and its own name too", () => {
    const renamed = { ...clean, label: "Storefront" };

    assert.equal(repositoryMatches({ repository: renamed, filter: "all", query: "store" }), true);
    assert.equal(repositoryMatches({ repository: renamed, filter: "all", query: "shop" }), true);
  });

  test("shows only repositories with a checkout that is out of sync", () => {
    assert.equal(repositoryMatches({ repository: clean, filter: "out-of-sync", query: "" }), false);
    assert.equal(repositoryMatches({ repository: behind, filter: "out-of-sync", query: "" }), true);
  });

  test("counts only uncommitted files as changes, not commits to pull or stashes", () => {
    const stashed = repository("web", [
      checkout({ stashes: { items: [{ index: 0, message: "wip", sha: null }], total: 1 } }),
    ]);

    const untracked = repository("docs", [
      checkout({ untracked: { items: ["notes.md"], total: 1 } }),
    ]);

    assert.equal(repositoryMatches({ repository: behind, filter: "changes", query: "" }), false);
    assert.equal(repositoryMatches({ repository: stashed, filter: "changes", query: "" }), false);
    assert.equal(repositoryMatches({ repository: untracked, filter: "changes", query: "" }), true);
  });

  test("keeps unreadable checkouts in every filter", () => {
    assert.equal(repositoryMatches({ repository: unreadable, filter: "changes", query: "" }), true);
    assert.equal(
      repositoryMatches({ repository: unreadable, filter: "out-of-sync", query: "" }),
      true,
    );
  });
});
