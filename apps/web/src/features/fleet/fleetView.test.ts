import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";

import {
  checkoutWith,
  featureCheckout,
  mainGit,
  repository,
} from "../actions/testActionTargets.ts";
import { groupChoices, ungrouped } from "../overview/overviewSections.ts";
import { countPassing, currentReadings, describeFleet, fleetSections } from "./fleetView.ts";
import { at, cloud, fleet, homelab, machine, offline } from "./testFleet.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { FleetView } from "@fleetfrog/protocol/domain/preferences";

const usage: NonNullable<Machine["usage"]> = {
  cpuUsedShare: 0.2,
  memoryUsedBytes: null,
  disks: [],
  loadAverage: [0, 0, 0],
  sampledAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
};

const named = (index: number, customName: string, rest: Partial<Machine> = {}): Machine => ({
  ...machine,
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-00000000000${index}`),
  customName,
  usage,
  ...rest,
});

const everything = { selection: null, search: "", filters: [] } as const;

function shown(
  machines: ReadonlyArray<Machine>,
  options: Partial<Parameters<typeof fleetSections>[2]> & Partial<FleetView> = {},
) {
  const { selection, search, filters, ...view } = { ...everything, ...options };
  const value: Fleet = { ...fleet, groups: [cloud, homelab], machines };

  return fleetSections(value, describeFleet({ fleet: value, receivedAt: at }), {
    selection,
    search,
    filters,
    view: { ...defaultFleetView, ...view },
    costs: null,
  }).map(({ group, items: found }) => [group?.name ?? null, found.map(({ name }) => name)]);
}

const nas = named(1, "nas", { groupId: homelab.id });
const laptop = named(2, "laptop");

test("machines without a group follow the groups, and an empty group shows unless it's hidden", () => {
  assert.deepEqual(shown([laptop, nas], { hideEmptyGroups: false }), [
    ["Cloud", []],
    ["Homelab", ["nas"]],
    [null, ["laptop"]],
  ]);
});

test("a search finds machines by their group and hides the groups without a match", () => {
  assert.deepEqual(shown([laptop, nas], { search: " HOMELAB " }), [["Homelab", ["nas"]]]);
  assert.deepEqual(shown([laptop, nas], { search: "printer" }), []);
});

test("choosing a group, or the machines without one, shows only those", () => {
  assert.deepEqual(shown([laptop, nas], { selection: homelab.id }), [["Homelab", ["nas"]]]);
  assert.deepEqual(shown([laptop, nas], { selection: ungrouped }), [[null, ["laptop"]]]);
});

test("a filter counts only the machines in the chosen group that match the search", () => {
  const spare = named(3, "spare nas", { groupId: homelab.id, connection: offline.connection });
  const value: Fleet = { ...fleet, groups: [homelab], machines: [laptop, nas, spare] };

  const counts = (selection: typeof homelab.id | null, search: string) => {
    const count = countPassing(value, describeFleet({ fleet: value, receivedAt: at }), {
      selection,
      search,
    });

    return [count("online"), count("offline")];
  };

  assert.deepEqual(counts(null, ""), [2, 1]);
  assert.deepEqual(counts(homelab.id, ""), [1, 1]);
  assert.deepEqual(counts(homelab.id, "spare"), [0, 1]);
});

test("turning groups off lists every machine together", () => {
  assert.deepEqual(shown([laptop, nas], { grouped: false }), [[null, ["laptop", "nas"]]]);
});

test("a machine without a reading sorts last in both directions", () => {
  const quiet = named(3, "quiet", { usage: null });
  const busy = named(4, "busy", { usage: { ...usage, cpuUsedShare: 0.9 } });

  const order = (descending: boolean) =>
    shown([quiet, laptop, busy], { grouped: false, sort: { by: "cpu", descending } });

  assert.deepEqual(order(true), [[null, ["busy", "laptop", "quiet"]]]);
  assert.deepEqual(order(false), [[null, ["laptop", "busy", "quiet"]]]);
});

test("sorting by network counts what a machine receives and sends", () => {
  const speed = (receivedBytesPerSecond: number, sentBytesPerSecond: number) => ({
    usage: { ...usage, networkSpeed: { receivedBytesPerSecond, sentBytesPerSecond } },
  });

  const reader = named(3, "reader", speed(500, 0));
  const backup = named(4, "backup", speed(100, 900));

  assert.deepEqual(
    shown([laptop, reader, backup], { grouped: false, sort: { by: "network", descending: true } }),
    [[null, ["backup", "reader", "laptop"]]],
  );
});

test("a reading from before a machine disconnected doesn't count as current", () => {
  const stopped = named(3, "stopped", { connection: offline.connection });

  assert.deepEqual(
    shown([stopped, laptop], { grouped: false, sort: { by: "cpu", descending: false } }),
    [[null, ["laptop", "stopped"]]],
  );
});

test("running coding agents do not put the machine in Needs attention", () => {
  const busy = named(1, "work", { usage: { ...usage, runningCodingAgents: 8 } });

  assert.deepEqual(
    shown([busy], { grouped: false, filters: ["attention"] }).flatMap(([, found]) => found),
    [],
  );
});

test("a nearly full home filesystem needs attention even when its thin pool has room", () => {
  const pool = {
    name: "vg/store",
    holdsHome: false,
    totalBytes: 1000,
    freeBytes: 900,
    purgeableBytes: 0,
  };

  const home = {
    name: "/home",
    holdsHome: true,
    totalBytes: 100,
    freeBytes: 5,
    purgeableBytes: 0,
    thinPool: pool.name,
  };

  const computer = named(1, "work", { usage: { ...usage, disks: [home, pool] } });
  const readings = currentReadings(computer);
  assert.deepEqual(readings.nearlyFullDisks, [home]);
  assert.equal(readings.disk, 0.1);
  assert.equal(currentReadings({ ...computer, diskFigure: { _tag: "FullestDisk" } }).disk, 0.95);
});

test("a disk at 90% needs attention beside a large empty one, and that filter combines with online and offline", () => {
  const disk = (freeBytes: number) => ({
    usage: {
      ...usage,
      disks: [
        { name: "/", holdsHome: true, totalBytes: 100, freeBytes, purgeableBytes: 0 },
        { name: "crates", holdsHome: false, totalBytes: 9000, freeBytes: 9000, purgeableBytes: 0 },
      ],
    },
  });

  const full = named(3, "full", disk(10));
  const roomy = named(4, "roomy", disk(11));

  const failed = named(5, "failed", {
    connection: offline.connection,
    update: {
      _tag: "Failed",
      version: "1.1.0",
      failures: 1,
      message: "Disk full",
      at: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
    },
  });

  const names = (filters: ReadonlyArray<"online" | "offline" | "attention">) =>
    shown([full, roomy, failed], { grouped: false, filters }).flatMap(([, found]) => found);

  assert.deepEqual(names(["attention"]), ["full", "failed"]);
  assert.deepEqual(names(["attention", "online"]), ["full"]);
  assert.deepEqual(names(["online", "offline"]), ["full", "roomy", "failed"]);
});

test("the choice for machines without a group appears only when there are some", () => {
  const labels = (machines: ReadonlyArray<Machine>) => {
    const value = { ...fleet, groups: [homelab], machines };

    return groupChoices(value.groups, describeFleet({ fleet: value, receivedAt: at }), {
      hideEmptyGroups: false,
      others: "Other machines",
    }).map(({ label, count }) => [label, count]);
  };

  assert.deepEqual(labels([nas]), [
    ["All", 1],
    ["Homelab", 1],
  ]);
  assert.deepEqual(labels([nas, laptop]), [
    ["All", 2],
    ["Homelab", 1],
    ["Other machines", 1],
  ]);
});

test("a repository with commits on GitHub that haven't been fetched counts as one to pull", () => {
  const checkout = checkoutWith(mainGit);
  assert(checkout.github);

  const [described] = describeFleet({
    receivedAt: at,
    fleet: {
      ...fleet,
      repositories: [
        {
          ...repository,
          checkouts: [
            {
              machineId: machine.id,
              checkout: { ...checkout, github: { ...checkout.github, remoteSha: "newer-sha" } },
            },
          ],
        },
      ],
    },
  });

  assert.equal(described?.repositories.toPull, 1);
});

test("commits waiting in a worktree count as something to push", () => {
  const upstream = { name: "origin/feature", ahead: 2, behind: 0, gone: false };

  const [described] = describeFleet({
    receivedAt: at,
    fleet: {
      ...fleet,
      repositories: [
        {
          ...repository,
          checkouts: [
            { machineId: machine.id, checkout: checkoutWith(mainGit) },
            {
              machineId: machine.id,
              checkout: {
                ...featureCheckout,
                status: {
                  _tag: "Read",
                  git: { ...mainGit, head: { _tag: "Branch", name: "feature", upstream } },
                },
              },
            },
          ],
        },
      ],
    },
  });

  assert.equal(described?.repositories.toPush, 1);
  assert.equal(described?.repositories.toPull, 0);
});

test("Git state and enough purgeable space leave the machine out of Needs attention", () => {
  const disk = { name: "/", holdsHome: true, totalBytes: 100, freeBytes: 1, purgeableBytes: 10 };
  const item = { ...machine, usage: { ...usage, disks: [disk] } };

  const [described] = describeFleet({
    receivedAt: at,
    fleet: {
      ...fleet,
      machines: [item],
      repositories: [
        {
          ...repository,
          checkouts: [
            { machineId: machine.id, checkout: checkoutWith({ ...mainGit, operation: "rebase" }) },
          ],
        },
      ],
    },
  });

  assert.equal(described?.repositories.problems, 1);
  assert.equal(described?.needsAttention, false);
});
