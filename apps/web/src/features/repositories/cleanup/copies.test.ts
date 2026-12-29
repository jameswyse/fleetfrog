import { DateTime, Predicate, Schema } from "effect";
import { assert, test } from "ubqtest";

import { CheckoutDiskUse } from "@fleetfrog/protocol/domain/diskUse";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import {
  checkout,
  checkoutWith,
  featureCheckout,
  fleet,
  machine,
  mainGit,
  repository,
} from "../../actions/testActionTargets.ts";
import { listedCopies, workingCopies } from "./copies.ts";
import { folderGroups, initialOpen, repoGroups } from "./FolderSizes.ts";
import { choice } from "./selection.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";

const measuredAt = checkout.scannedAt;

const use = {
  path: checkout.path,
  changedAt: DateTime.subtract(measuredAt, { days: 7 }),
  bytes: 5_000_000,
  rebuildableBytes: 200_000,
  incomplete: false,
};

const reading = { machineId: machine.id, measuredAt, checkouts: [use] };

test("folder sizes belong to the current paths on each machine, even before the next measurement", () => {
  const other = { ...machine, id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000") };

  const rows = workingCopies(
    {
      machines: [machine, other],
      repositories: [
        { ...repository, checkouts: [...repository.checkouts, { machineId: other.id, checkout }] },
      ],
    },
    [{ ...reading, checkouts: [use, { ...use, path: "/gone" }] }],
  );

  assert.deepEqual(
    rows.map((row) => [row.machine.id, row.checkout.path, row.use?.bytes]),
    [
      [machine.id, checkout.path, use.bytes],
      [machine.id, featureCheckout.path, undefined],
      [other.id, checkout.path, undefined],
    ],
  );
  assert.deepEqual(
    listedCopies(rows, { machine: other.id }).map((row) => row.measuredAt),
    [undefined],
  );
  assert.deepEqual(workingCopies({ ...fleet, repositories: [] }, [reading]), []);
});

test("folder filters combine with search and ordering uses the chosen measurement", () => {
  const linked = {
    ...use,
    path: featureCheckout.path,
    bytes: 2_000_000,
    rebuildableBytes: 1_500_000,
    changedAt: DateTime.subtract(measuredAt, { days: 30 }),
  };

  const rows = workingCopies({ ...fleet, repositories: [repository] }, [
    { ...reading, checkouts: [linked, use] },
  ]);

  const paths = (search: Parameters<typeof listedCopies>[1]) =>
    listedCopies(rows, search).map((row) => row.checkout.path);

  assert.deepEqual(paths({}), [checkout.path, featureCheckout.path]);
  assert.deepEqual(paths({ sort: "oldest" }), [featureCheckout.path, checkout.path]);
  assert.deepEqual(paths({ sort: "rebuildable" }), [featureCheckout.path, checkout.path]);
  assert.deepEqual(paths({ q: "  FEATURE ", show: "worktrees", age: "30" }), [
    featureCheckout.path,
  ]);
  assert.deepEqual(paths({ age: "30", show: "main" }), []);
});

test("Finished leaves out incomplete measurements, recent files, edits and unavailable Git status", () => {
  const finished = (folder: Checkout, measurement = use) => {
    const rows = workingCopies(
      {
        ...fleet,
        repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: folder }] }],
      },
      [{ ...reading, checkouts: [measurement] }],
    );

    return listedCopies(rows, { show: "finished" }).length;
  };

  const merged = checkoutWith({
    ...mainGit,
    lastCommit: { sha: "abc", subject: "Feature", committedAt: measuredAt },
  });

  const withProof = {
    ...merged,
    github: {
      defaultBranch: "main",
      remoteSha: "main-sha",
      trackingSha: "main-sha",
      pullRequests: [],
      checkedAt: measuredAt,
      mergedPullRequests: [
        { sha: "abc", branch: "current", number: 1, url: "https://example.org/pr/1" },
      ],
    },
  };

  assert.equal(
    finished(withProof, { ...use, changedAt: DateTime.subtract(measuredAt, { hours: 23 }) }),
    1,
  );
  assert.equal(
    finished(withProof, { ...use, changedAt: DateTime.subtract(measuredAt, { hours: 24 }) }),
    1,
  );
  assert.equal(finished(checkout), 1);
  assert.equal(finished(checkout, { ...use, incomplete: true }), 0);
  assert.equal(
    finished(checkout, { ...use, changedAt: DateTime.subtract(measuredAt, { hours: 167 }) }),
    0,
  );
  assert.equal(
    finished(checkoutWith({ ...mainGit, untracked: { items: ["local"], total: 1 } })),
    0,
  );
  assert.equal(finished({ ...checkout, unavailable: true }), 0);
  assert.equal(finished({ ...checkout, status: { _tag: "Failed", message: "Missing" } }), 0);
});

test("a folder list over the action limit cannot be cleared as a partial selection", () => {
  assert(machine.connection._tag === "Online");

  const online = {
    ...machine,
    connection: {
      ...machine.connection,
      capabilities: {
        ...machine.connection.capabilities,
        checksCleanup: true,
        clearsRebuildable: true,
      },
    },
  };

  const copy = checkoutWith({
    ...mainGit,
    lastCommit: { sha: "abc", subject: "first", committedAt: measuredAt },
  });

  const [row] = workingCopies(
    {
      ...fleet,
      machines: [online],
      repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: copy }] }],
    },
    [],
  );

  assert(row);

  const select = (length: number) =>
    choice(
      {
        ...row,
        use: Schema.decodeSync(CheckoutDiskUse)({
          ...use,
          changedAt: null,
          cleanup: {
            folderId: "dir",
            branch: "current",
            commit: "abc",
            repositoryKey: repository.key,
          },
          rebuildableFolders: Array.from({ length }, (_, i) => ({
            path: String(i) + "/target",
            stamp: "file",
          })),
        }),
      },
      { builds: true },
    );

  assert(!Predicate.isString(select(5000)));
  assert(select(5001) === "Over 5,000 build folders");
});

test("sort by combined size and keep each main copy above its worktrees", () => {
  const second = checkoutWith(mainGit, "/src/shop2");

  const rows = workingCopies(
    {
      ...fleet,
      repositories: [
        {
          ...repository,
          checkouts: [...repository.checkouts, { machineId: machine.id, checkout: second }],
        },
      ],
    },
    [
      {
        ...reading,
        checkouts: [
          use,
          { ...use, path: featureCheckout.path, bytes: 6000000 },
          { ...use, path: second.path, bytes: 9000000 },
        ],
      },
    ],
  );

  const groups = folderGroups(listedCopies(rows, {}), undefined);
  assert.deepEqual(
    groups.map(({ bytes, members }) => [bytes, members.map((copy) => copy.checkout.path)]),
    [
      [11000000, [checkout.path, featureCheckout.path]],
      [9000000, [second.path]],
    ],
  );
});

test("repo totals span machines, separate identical names and use build sizes in build mode", () => {
  const other = {
    ...machine,
    customName: "remote",
    id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  };

  const fork = RepositoryKey.make("another/shop");
  const second = checkoutWith(mainGit, "/src/another/shop");

  const rows = workingCopies(
    {
      machines: [machine, other],
      repositories: [
        {
          ...repository,
          checkouts: [
            { machineId: machine.id, checkout },
            { machineId: other.id, checkout },
          ],
        },
        { ...repository, key: fork, checkouts: [{ machineId: machine.id, checkout: second }] },
      ],
    },
    [
      {
        ...reading,
        checkouts: [use, { ...use, path: second.path, bytes: 7000000, rebuildableBytes: 600000 }],
      },
      { ...reading, machineId: other.id, checkouts: [{ ...use, rebuildableBytes: 0 }] },
    ],
  );

  const groups = repoGroups(rows, {}, { builds: false });
  assert.deepEqual(
    groups.map(({ key, bytes }) => [key, bytes]),
    [
      [repository.key, 10000000],
      [fork, 7000000],
    ],
  );
  assert.deepEqual(
    repoGroups(rows, {}, { builds: true }).map(({ key, bytes }) => [key, bytes]),
    [
      [fork, 600000],
      [repository.key, 200000],
    ],
  );
  assert.deepEqual(repoGroups(rows, {}, { builds: true })[1]?.machines, [machine]);
  assert.deepEqual(initialOpen(groups, {}), []);
  assert.deepEqual(initialOpen(groups, { q: "shop" }), []);
  assert.deepEqual(initialOpen(groups, { q: "/src" }), [repository.key, fork]);
  assert.deepEqual(initialOpen(groups.slice(0, 1), {}), [repository.key]);
});
