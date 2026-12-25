import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { summariseCheckout } from "./checkoutSummary.ts";

import type { Checkout, GitStatus } from "./checkout.ts";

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
