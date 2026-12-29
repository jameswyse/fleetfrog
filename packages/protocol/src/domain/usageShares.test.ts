import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { usageShares } from "./usageShares.ts";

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

describe("usageShares", () => {
  test("gives memory as a share of what the machine has", () => {
    assert.deepEqual(usageShares(usage, system), { cpu: 0.375, gpu: null, memory: 0.25 });
  });

  test("leaves out a share whose total is missing or zero", () => {
    assert.deepEqual(usageShares(usage, null), { cpu: 0.375, gpu: null, memory: null });
    assert.deepEqual(usageShares(usage, { ...system, memoryBytes: 0 }), {
      cpu: 0.375,
      gpu: null,
      memory: null,
    });
  });
});
