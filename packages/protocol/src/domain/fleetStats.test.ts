import { assert, test } from "ubqtest";

import { fleetStats } from "./fleetStats.ts";

const system = { cpu: { cores: 8 }, memoryBytes: 16 * 1024 ** 3 };

const pool = {
  name: "pool",
  totalBytes: 500e9,
  freeBytes: 100e9,
  purgeableBytes: 0,
  holdsHome: false,
};

const usage = { disks: [pool, { ...pool, name: "/", thinPool: "pool", holdsHome: true }] };

test("each total counts its own reports, omitting excluded machines and volumes inside a pool", () => {
  assert.deepEqual(
    fleetStats([
      { system, usage },
      { system: null, usage },
      { system, usage: null },
      { system: null, usage: null },
      { system, usage, includeInFleetStats: false },
    ]),
    {
      machines: 4,
      cpuCores: { machines: 2, total: 16 },
      memoryBytes: { machines: 2, total: 32 * 1024 ** 3 },
      diskBytes: { machines: 2, total: 1e12 },
    },
  );
});

test("an empty fleet or a missing capacity has no reading", () => {
  const unknown = { machines: 0, total: null };
  assert.deepEqual(fleetStats([]), {
    machines: 0,
    cpuCores: unknown,
    memoryBytes: unknown,
    diskBytes: unknown,
  });
  assert.deepEqual(
    fleetStats([{ system: { cpu: { cores: 0 }, memoryBytes: 0 }, usage: { disks: [] } }]),
    { machines: 1, cpuCores: unknown, memoryBytes: unknown, diskBytes: unknown },
  );
});
