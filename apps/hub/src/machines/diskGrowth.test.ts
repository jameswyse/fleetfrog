import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { diskGrowth } from "./diskGrowth.ts";

import type { CheckoutDiskUse, DiskUse, LargeItem } from "@fleetfrog/protocol/domain/diskUse";

const before = DateTime.makeUnsafe("2026-12-30T00:00:00.000Z");
const after = DateTime.makeUnsafe("2027-01-10T00:00:00.000Z");

interface Scan {
  readonly usedGB: number;
  readonly containers?: number;
  readonly containersIncomplete?: boolean;
  readonly containerParts?: Readonly<Record<string, number>>;
  readonly sessions?: number;
  readonly repositories?: number;
  readonly checkouts?: ReadonlyArray<CheckoutDiskUse>;
  readonly items?: ReadonlyArray<LargeItem>;
  readonly largeItemsMeasured?: boolean;
  readonly diskName?: string;
}

const scan = (
  measuredAt: DateTime.Utc,
  {
    usedGB,
    containers = 20,
    containersIncomplete = false,
    containerParts = { Images: containers },
    sessions = 5,
    repositories = 40,
    checkouts = [],
    items = [],
    largeItemsMeasured = true,
    diskName = "/",
  }: Scan,
): DiskUse => ({
  measuredAt,
  disk: {
    name: diskName,
    holdsHome: true,
    totalBytes: 500e9,
    freeBytes: (500 - usedGB) * 1e9,
    purgeableBytes: 0,
  },
  sharesBlocks: false,
  groups: [
    {
      kind: "containers",
      bytes: containers * 1e9,
      incomplete: containersIncomplete,
      parts: Object.entries(containerParts).map(([name, gigabytes]) => ({
        name,
        bytes: gigabytes * 1e9,
      })),
    },
    { kind: "sessions", bytes: sessions * 1e9, incomplete: false, parts: [] },
    { kind: "repositories", bytes: repositories * 1e9, incomplete: false, parts: [] },
  ],
  checkouts,
  ...(largeItemsMeasured && { largeItems: { items, completeAboveBytes: 1e9 } }),
});

const item = (path: string, gigabytes: number, incomplete = false): LargeItem => ({
  path,
  kind: "folder",
  bytes: gigabytes * 1e9,
  incomplete,
});

const checkout = (path: string, changedAt: DateTime.Utc | null): CheckoutDiskUse => ({
  path,
  bytes: 30e9,
  rebuildableBytes: 0,
  changedAt,
  incomplete: false,
});

const growth = (previous: Scan, latest: Scan) => {
  const found = diskGrowth(scan(before, previous), scan(after, latest));

  return (
    found && [
      found.grew._tag === "Group" ? found.grew.kind : found.grew.path,
      found.bytes / 1e9,
      found.atLeast,
    ]
  );
};

test("names whichever category or folder grew most since the earlier scan", () => {
  assert.deepEqual(
    growth(
      { usedGB: 400, items: [item("/home/kit/models", 10)] },
      { usedGB: 460, containers: 35, items: [item("/home/kit/models", 50)] },
    ),
    ["/home/kit/models", 40, false],
  );
  assert.deepEqual(growth({ usedGB: 400 }, { usedGB: 460, containers: 70 }), [
    "containers",
    50,
    false,
  ]);
  assert.deepEqual(diskGrowth(scan(before, { usedGB: 400 }), scan(after, { usedGB: 460 })), null);
});

test("a folder that wasn't large before grew by at least what it holds past the listing limit", () => {
  assert.deepEqual(
    growth({ usedGB: 400 }, { usedGB: 430, items: [item("/home/kit/old/target", 24)] }),
    ["/home/kit/old/target", 23, true],
  );
});

test("says nothing when the earlier scan can't show what a folder or category held", () => {
  const latest = { usedGB: 460, items: [item("/home/kit/models", 50)] };

  assert.equal(growth({ usedGB: 400, largeItemsMeasured: false }, latest), null);
  assert.equal(growth({ usedGB: 400, items: [item("/home/kit/models", 9, true)] }, latest), null);
  assert.equal(growth({ usedGB: 400, items: [item("/home/kit/models/old", 45)] }, latest), null);
  assert.equal(
    growth({ usedGB: 400, checkouts: [checkout("/home/kit/models/pump", before)] }, latest),
    null,
  );
  assert.equal(
    growth(
      { usedGB: 400, containersIncomplete: true, containerParts: {} },
      { usedGB: 460, containers: 70 },
    ),
    null,
  );
});

test("containers a Mac can only read in part are compared by the parts it read both times", () => {
  const mac = { usedGB: 400, containersIncomplete: true };
  const later = { ...mac, usedGB: 460 };

  assert.deepEqual(
    growth(
      { ...mac, containers: 21, containerParts: { Images: 20, "Build cache": 1 } },
      { ...later, containers: 75, containerParts: { Images: 70, Volumes: 5 } },
    ),
    ["containers", 49, false],
  );
  assert.equal(
    growth(
      { ...mac, containers: 70, containerParts: { Images: 20, Volumes: 50 } },
      { ...later, containers: 70, containerParts: { Images: 70 } },
    ),
    null,
  );
  assert.equal(
    growth(
      { ...mac, containers: 1, containerParts: { "Build cache": 1 } },
      { ...later, containers: 50, containerParts: { Images: 50 } },
    ),
    null,
  );
});

test("the first containers on a disk are growth", () => {
  assert.deepEqual(growth({ usedGB: 400, containers: 0 }, { usedGB: 460, containers: 50 }), [
    "containers",
    50,
    false,
  ]);
});

test("a new folder inside a listed one grew by what the listed one can't have held", () => {
  const temporary = (path: string, gigabytes: number) => ({
    ...item(path, gigabytes),
    kind: "temporary" as const,
  });

  assert.deepEqual(
    growth(
      { usedGB: 400, items: [temporary("/tmp", 2)] },
      { usedGB: 460, items: [temporary("/tmp/build", 60), temporary("/tmp", 2)] },
    ),
    ["/tmp/build", 58, true],
  );
});

test("something counted elsewhere before isn't growth", () => {
  const grown = { usedGB: 430 };

  const storage = { ...grown, containers: 0, items: [item("/home/kit/.colima", 30)] };
  assert.equal(growth({ usedGB: 400 }, storage), null);

  const whole = [item("/tmp/survey", 30)];
  const split = [item("/tmp/survey/map", 28)];
  assert.equal(growth({ usedGB: 400, items: whole }, { ...grown, items: split }), null);
  assert.equal(growth({ usedGB: 400, items: split }, { ...grown, items: whole }), null);

  assert.equal(growth({ usedGB: 400, sessions: 0 }, { ...grown, sessions: 30 }), null);
});

test("says nothing when something it can't compare may have grown more", () => {
  const items = (gigabytes: number) => [item("/home/kit/models", gigabytes)];

  assert.equal(
    growth(
      { usedGB: 400, containersIncomplete: true, containerParts: {}, items: items(10) },
      { usedGB: 480, containers: 70, items: items(36) },
    ),
    null,
  );
});

test("says nothing when what grew most grew by more than the disk did", () => {
  assert.equal(
    growth(
      { usedGB: 400, items: [item("/home/kit/models", 10)] },
      { usedGB: 460, containers: 40, items: [item("/home/kit/models", 100)] },
    ),
    null,
  );
});

test("a repository the earlier scan missed isn't growth, but a new clone is", () => {
  const latest = (changedAt: DateTime.Utc | null) => ({
    usedGB: 440,
    repositories: 75,
    checkouts: [checkout("/home/kit/pump", changedAt)],
  });

  assert.equal(growth({ usedGB: 400 }, latest(DateTime.subtract(before, { days: 9 }))), null);
  assert.equal(growth({ usedGB: 400 }, latest(null)), null);
  const edited = latest(DateTime.add(before, { days: 2 }));
  assert.equal(growth({ usedGB: 400, items: [item("/home/kit/pump", 35)] }, edited), null);
  assert.deepEqual(growth({ usedGB: 400 }, edited), ["repositories", 35, false]);
});

test("says nothing about growth that doesn't explain the disk's", () => {
  assert.equal(growth({ usedGB: 400 }, { usedGB: 390, containers: 50 }), null);
  assert.equal(growth({ usedGB: 400 }, { usedGB: 410, containers: 50 }), null);
  assert.equal(growth({ usedGB: 300 }, { usedGB: 460, containers: 30 }), null);
  assert.equal(growth({ usedGB: 400 }, { usedGB: 400.9, containers: 20.9 }), null);
  assert.equal(growth({ usedGB: 400, diskName: "/old" }, { usedGB: 460, containers: 70 }), null);
});
