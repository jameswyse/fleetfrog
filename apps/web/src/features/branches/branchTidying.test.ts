import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { branchesInOtherWorktrees, isPreselected, tidyCandidates } from "./branchTidying.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe("2026-09-26T00:00:00Z");

function branch(
  name: string,
  tip: { readonly sha?: string; readonly merged?: boolean; readonly pushed?: boolean } = {},
) {
  return {
    name,
    upstream: null,
    tip: {
      sha: tip.sha ?? `${name}-sha`,
      subject: "Work",
      committedAt: at,
      merged: tip.merged ?? false,
      pushed: tip.pushed ?? tip.merged ?? false,
      localCommits: tip.pushed === true || tip.merged === true ? 0 : 2,
    },
  };
}

const branches = [
  branch("main", { merged: true }),
  branch("current"),
  branch("done", { merged: true }),
  branch("squashed", { sha: "squashed-tip", pushed: true }),
  branch("squashed-then-changed", { sha: "newer-tip", pushed: true }),
  branch("pushed", { pushed: true }),
  branch("local"),
  branch("elsewhere"),
];

const git: GitStatus = {
  head: { _tag: "Branch", name: "current", upstream: null },
  operation: null,
  lastCommit: null,
  changed: { items: [], total: 0 },
  untracked: { items: [], total: 0 },
  stashes: { items: [], total: 0 },
  branches: { items: branches, total: branches.length },
  defaultBranch: "main",
  deletedBranches: { items: [], total: 0 },
  droppedStashes: { items: [], total: 0 },
  worktrees: [],
  lastFetchedAt: null,
};

const checkout: Checkout = {
  path: "/home/dev/Projects/shop",
  identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
  originUrl: null,
  directoryName: "shop",
  placement: { _tag: "Projects" },
  worktree: { _tag: "Main" },
  status: { _tag: "Read", git },
  github: {
    defaultBranch: "main",
    remoteSha: "main-sha",
    trackingSha: "main-sha",
    pullRequests: [],
    mergedPullRequests: [
      {
        number: 7,
        url: "https://github.com/acme/shop/pull/7",
        branch: "squashed",
        sha: "squashed-tip",
      },
      {
        number: 8,
        url: "https://github.com/acme/shop/pull/8",
        branch: "squashed-then-changed",
        sha: "older-tip",
      },
    ],
    checkedAt: at,
  },
  scannedAt: at,
};

describe("tidyCandidates", () => {
  const { candidates, kept } = tidyCandidates({
    checkout,
    git,
    inOtherWorktrees: new Map([["elsewhere", "/home/dev/Projects/shop-elsewhere"]]),
    ignoredBranches: [],
  });

  const standings = new Map(candidates.map(({ name, standing }) => [name, standing._tag]));

  test("keeps the current and other worktrees' branches, saying what to do first", () => {
    assert.deepEqual(
      new Set(standings.keys()),
      new Set(["main", "done", "squashed", "squashed-then-changed", "pushed", "local"]),
    );
    assert.deepEqual(
      kept.map(({ name }) => name),
      ["current", "elsewhere"],
    );
    assert.contains(kept[1]?.reason, "/home/dev/Projects/shop-elsewhere");
  });

  test("offers the default branch without choosing it to start with", () => {
    const main = candidates.find(({ name }) => name === "main");

    assert.equal(main?.isDefault, true);
    assert.equal(main !== undefined && isPreselected(main), false);
    assert.deepEqual(
      candidates.filter(isPreselected).map(({ name }) => name),
      ["done", "squashed"],
    );
  });

  test("counts a merged pull request only when it was merged at the branch's tip", () => {
    assert.equal(standings.get("done"), "Merged");
    assert.equal(standings.get("squashed"), "MergedPullRequest");
    assert.equal(standings.get("squashed-then-changed"), "Pushed");
    assert.equal(standings.get("local"), "LocalOnly");
  });

  test("leaves out ignored branches, even ones it would otherwise keep", () => {
    const tidying = tidyCandidates({
      checkout,
      git,
      inOtherWorktrees: new Map([["elsewhere", "/home/dev/Projects/shop-elsewhere"]]),
      ignoredBranches: ["main", "current", "release"],
    });

    assert.notContains(
      tidying.candidates.map(({ name }) => name),
      "main",
    );
    assert.deepEqual(
      tidying.kept.map(({ name }) => name),
      ["elsewhere"],
    );
    assert.deepEqual(tidying.ignored, ["main", "current"]);
  });
});

describe("branchesInOtherWorktrees", () => {
  test("includes branches of worktrees the main checkout lists, even ones whose links broke", () => {
    const machineId = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

    const main: Checkout = {
      ...checkout,
      status: {
        _tag: "Read",
        git: {
          ...git,
          worktrees: [
            { path: "/home/dev/Projects/shop-fix", branch: "fix", state: "Broken" },
            { path: "/home/dev/Projects/shop-feature", branch: "feature", state: "Present" },
          ],
        },
      },
    };

    const linked: Checkout = {
      ...checkout,
      path: "/home/dev/Projects/shop-feature",
      worktree: { _tag: "Linked", mainPath: checkout.path },
      status: {
        _tag: "Read",
        git: { ...git, head: { _tag: "Branch", name: "feature", upstream: null } },
      },
    };

    const repository: Repository = {
      key: RepositoryKey.make("remote:github.com/acme/shop"),
      identity: checkout.identity,
      name: "shop",
      label: "shop",
      icon: null,
      checkouts: [
        { machineId, checkout: main },
        { machineId, checkout: linked },
      ],
    };

    assert.deepEqual(
      new Set(branchesInOtherWorktrees({ repository, machineId, checkout: main }).keys()),
      new Set(["fix", "feature"]),
    );
    assert.deepEqual(
      new Set(branchesInOtherWorktrees({ repository, machineId, checkout: linked }).keys()),
      new Set(["current", "fix"]),
    );
  });
});
