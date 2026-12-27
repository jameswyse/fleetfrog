import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { checkoutWith, machine, mainGit, repository } from "../actions/testActionTargets.ts";
import { cellFor } from "./cellSummary.ts";
import { fleetPullRequests, githubSummary } from "./githubSummary.ts";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";
import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";

const at = (minutes: number) =>
  DateTime.add(DateTime.makeUnsafe("2026-09-26T00:00:00Z"), { minutes });

const pull = (number: number, title: string, branch = `branch-${number}`): PullRequest => ({
  number,
  title,
  url: `https://github.com/acme/shop/pull/${number}`,
  branch,
  draft: false,
});

const byHub = (pullRequests: ReadonlyArray<PullRequest>, onlyOwn = false) => ({
  github: { key: repository.key, pullRequests, onlyOwn, readAt: at(10) },
});

const checked = (minutes: number, ...pullRequests: ReadonlyArray<PullRequest>) => ({
  machineId: machine.id,
  checkout: {
    ...checkoutWith(mainGit, `/p/shop-${minutes}`, { _tag: "Main" }),
    github: {
      defaultBranch: "main",
      remoteSha: "a",
      trackingSha: "a",
      pullRequests,
      mergedPullRequests: [],
      checkedAt: at(minutes),
    },
  },
});

const shown = (
  reading: { readonly github?: PullRequestReading },
  ...checkouts: (typeof repository)["checkouts"]
) =>
  githubSummary({ ...repository, checkouts, ...reading }).pullRequests.map(
    ({ number, title }) => `${number} ${title}`,
  );

test("a pull request both know shows once, as whoever looked last saw it", () => {
  assert.deepEqual(
    shown(
      byHub([pull(3, "Hub"), pull(4, "Hub")]),
      checked(5, pull(3, "Old")),
      checked(15, pull(4, "New")),
    ),
    ["4 New", "3 Hub"],
  );
});

test("one that closed since a machine looked is gone, and one opened since the hub looked shows", () => {
  assert.deepEqual(
    shown(byHub([]), checked(5, pull(1, "Closed")), checked(15, pull(2, "Opened"))),
    ["2 Opened"],
  );
});

test("one a machine saw merged after the hub looked is gone from the panel and the cell", () => {
  const { checkout } = checked(15);
  const merged = { number: 1, url: pull(1, "").url, branch: "current", sha: "a" };

  const entry = {
    machineId: machine.id,
    checkout: { ...checkout, github: { ...checkout.github, mergedPullRequests: [merged] } },
  };

  const reading = byHub([pull(1, "Merged", "current"), pull(2, "Open")]);

  assert.deepEqual(shown(reading, entry), ["2 Open"]);

  assert.equal(
    cellFor({ ...repository, checkouts: [entry], ...reading }, machine.id)?.pullRequests,
    0,
  );
});

test("where the hub reads only its account's own, a machine's others stay and the newer copy of a shared one shows", () => {
  const older = checked(5, pull(1, "Someone else's"), pull(2, "Old"));

  assert.deepEqual(shown(byHub([pull(2, "New")], true), older), ["2 New", "1 Someone else's"]);
});

test("without the hub, what the machines found shows as before", () => {
  assert.deepEqual(shown({}, checked(5, pull(1, "Early")), checked(15, pull(1, "Late"))), [
    "1 Late",
  ]);
});

test("a cell counts the pull request its branch has now, whether or not its machine could look", () => {
  const before = checked(5, pull(1, "Mine", "current"));

  const withoutGithub = {
    ...before,
    checkout: { ...before.checkout, github: null },
  };

  const counted = (entry: Parameters<typeof cellFor>[0]["checkouts"][number], reading = {}) =>
    cellFor({ ...repository, checkouts: [entry], ...reading }, machine.id)?.pullRequests;

  assert.equal(counted(before), 1);
  assert.equal(counted(before, byHub([])), 0);
  assert.equal(counted(before, byHub([], true)), 1);
  assert.equal(counted(before, byHub([pull(2, "Theirs", "current")])), 0);
  assert.equal(counted(withoutGithub), 0);
  assert.equal(counted(withoutGithub, byHub([pull(1, "Mine", "current")])), 1);
});

test("a machine alone reports a same-owner rename without publishing another owner's pulls", () => {
  const renamed = { ...pull(7, "Irrigate"), url: "https://github.com/acme/garden/pull/7" };
  const moved = { ...pull(8, "Elsewhere"), url: "https://github.com/other/garden/pull/8" };
  const old = { ...repository, checkouts: [checked(5, renamed, moved)] };
  assert.deepEqual(
    fleetPullRequests([old]).map((row) => row.pull.url),
    [renamed.url],
  );
});

test("a merge at the new address closes the machine report from the old checkout", () => {
  const renamed = { ...pull(7, "Irrigate"), url: "https://github.com/acme/garden/pull/7" };
  const old = { ...repository, checkouts: [checked(5, renamed, pull(8, "Inspect"))] };
  const { checkout, machineId } = checked(15);
  const merged = { number: 7, url: renamed.url, branch: renamed.branch, sha: "a" };

  const current = {
    ...repository,
    key: RepositoryKey.make("remote:github.com/acme/garden"),
    identity: { _tag: "Remote" as const, host: "github.com", path: "acme/garden" },
    checkouts: [
      {
        machineId,
        checkout: { ...checkout, github: { ...checkout.github, mergedPullRequests: [merged] } },
      },
    ],
  };

  assert.deepEqual(
    fleetPullRequests([old, current]).map((row) => row.pull.number),
    [8],
  );
});
