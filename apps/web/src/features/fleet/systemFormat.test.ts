import { assert, describe, test } from "ubqtest";

import {
  describeReadingAmount,
  formatMemory,
  freeSpace,
  shortProcessorName,
} from "./systemFormat.ts";
import { machine } from "./testFleet.ts";

describe("shortProcessorName", () => {
  test("keeps the maker, family and model, dropping marks, clock speed and core count", () => {
    assert.equal(shortProcessorName("AMD EPYC 7302P 16-Core Processor"), "AMD EPYC 7302P");
    assert.equal(
      shortProcessorName("Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz"),
      "Intel Core i7-8700K",
    );
    assert.equal(
      shortProcessorName("12th Gen Intel(R) Core(TM) i7-1260P"),
      "12th Gen Intel Core i7-1260P",
    );
    assert.equal(shortProcessorName("Apple M2 Max"), "Apple M2 Max");
  });
});

const measured = (memory: readonly [number, number], disk: readonly [number, number]) => ({
  ...machine,
  info: {
    ...machine.info,
    system: {
      os: "Debian 13",
      model: null,
      kind: null,
      hypervisor: null,
      architecture: "x64",
      cpu: { model: "Intel N305", cores: 8 },
      memoryBytes: memory[1] * 1024 ** 3,
      bootedAt: machine.pairedAt,
      versions: { git: null },
    },
  },
  usage: {
    cpuUsedShare: null,
    loadAverage: [0, 0, 0] as const,
    memoryUsedBytes: memory[0] * 1024 ** 3,
    disks: [
      {
        name: "/",
        holdsHome: true,
        totalBytes: disk[1] * 1000 ** 4,
        freeBytes: (disk[1] - disk[0]) * 1000 ** 4,
        purgeableBytes: 0,
      },
    ],
    sampledAt: machine.pairedAt,
  },
});

test("the amount used and the total are equally precise, and give a unit they share once", () => {
  const shown = (value: number) =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);

  const amounts = (fixture: ReturnType<typeof measured>) => [
    describeReadingAmount(fixture, "memory"),
    describeReadingAmount(fixture, "disk"),
  ];

  assert.deepEqual(amounts(measured([41.2, 64], [1.2, 2])), [
    `${shown(41.2)} of 64 GB`,
    `${shown(1.2)} of 2 TB`,
  ]);
  assert.deepEqual(amounts(measured([15.2, 15.4], [0.8, 2])), [
    `${shown(15.2)} of ${shown(15.4)} GB`,
    "800 GB of 2 TB",
  ]);
  assert.deepEqual(amounts(measured([0.25, 0.5], [0.1, 0.5])), ["256 of 512 MB", "100 of 500 GB"]);
});

test("free space is what the used amount leaves of the total, with the part macOS can purge", () => {
  const fixture = measured([48, 64], [1.5, 2]);

  assert.deepEqual(freeSpace(fixture, "memory"), { free: "16 GB", purgeable: null, where: null });
  assert.deepEqual(freeSpace(fixture, "disk"), { free: "500 GB", purgeable: null, where: null });

  const { usage } = fixture;

  const disks = usage.disks.map((disk) => ({
    ...disk,
    freeBytes: 400 * 1000 ** 3,
    purgeableBytes: 100 * 1000 ** 3,
  }));

  assert.deepEqual(freeSpace({ ...fixture, usage: { ...usage, disks } }, "disk"), {
    free: "500 GB",
    purgeable: "100 GB",
    where: null,
  });
});

test("a figure for some of a machine's disks says which, and one for all of them how many", () => {
  const fixture = measured([48, 64], [1, 2]);

  const crates = {
    name: "crates",
    holdsHome: false,
    totalBytes: 6 * 1000 ** 4,
    freeBytes: 2 * 1000 ** 4,
    purgeableBytes: 0,
  };

  const several = {
    ...fixture,
    usage: { ...fixture.usage, disks: [...fixture.usage.disks, crates] },
  };

  const chosen = { ...several, diskFigure: { _tag: "OneDisk", name: "crates" } as const };

  assert.equal(describeReadingAmount(several, "disk"), "5 of 8 TB");
  assert.deepEqual(freeSpace(several, "disk"), {
    free: "3 TB",
    purgeable: null,
    where: "across 2 disks",
  });
  assert.equal(describeReadingAmount(chosen, "disk"), "crates, 4 of 6 TB");
  assert.deepEqual(freeSpace(chosen, "disk"), {
    free: "2 TB",
    purgeable: null,
    where: "on crates",
  });
});

test("less than a gigabyte shows in megabytes, so a nearly full machine never reads 0 GB", () => {
  const fixture = measured([63.75, 64], [1.9996, 2]);

  assert.deepEqual(freeSpace(fixture, "memory"), { free: "256 MB", purgeable: null, where: null });
  assert.deepEqual(freeSpace(fixture, "disk"), { free: "400 MB", purgeable: null, where: null });
  assert.equal(formatMemory(512 * 1024 ** 2), "512 MB");
});
