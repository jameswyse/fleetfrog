import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { checkoutWith, mainGit } from "../actions/testActionTargets.ts";
import { repositoryMatches } from "./repositoryFilter.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

function checkout(git: Partial<GitStatus>) {
  return checkoutWith({
    ...mainGit,
    head: {
      _tag: "Branch",
      name: "main",
      upstream: { name: "origin/main", ahead: 0, behind: 0, gone: false },
    },
    ...git,
  });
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
