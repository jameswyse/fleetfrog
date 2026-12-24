import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { usageShares } from "./usageShares.ts";

import type { DiskFigure } from "./disk.ts";
import type { SystemInfo, SystemUsage } from "./machine.ts";

const at = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

const system: SystemInfo = {
  os: "macOS 26.1",
  model: null,
  kind: null,
  hypervisor: null,
  architecture: "arm64",
  cpu: { model: "Apple M4", cores: 10 },
  memoryBytes: 64,
  bootedAt: at,
  versions: { git: null },
};

const usage: SystemUsage = {
  cpuUsedShare: 0.375,
  disks: [{ name: "/", holdsHome: true, totalBytes: 100, freeBytes: 50, purgeableBytes: 10 }],
  memoryUsedBytes: 16,
  loadAverage: [0, 0, 0],
  sampledAt: at,
};

const allDisks: DiskFigure = { _tag: "AllDisks" };

describe("usageShares", () => {
  test("counts disk space macOS can purge as free", () => {
    assert.deepEqual(usageShares(usage, system, allDisks), { cpu: 0.375, memory: 0.25, disk: 0.4 });
  });

  test("leaves out a share whose total is missing or zero", () => {
    assert.deepEqual(usageShares(usage, null, allDisks), { cpu: 0.375, memory: null, disk: 0.4 });
    assert.deepEqual(
      usageShares({ ...usage, disks: [] }, { ...system, memoryBytes: 0 }, allDisks),
      { cpu: 0.375, memory: null, disk: null },
    );
  });
});
