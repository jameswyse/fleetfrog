import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

import { knownLinkType, maximumDisks } from "../domain/machine.ts";
import { ReportedUsage } from "./reportedUsage.ts";

const decode = Schema.decodeUnknownSync(Schema.toCodecJson(ReportedUsage));

const readings = {
  cpuUsedShare: 0.5,
  memoryUsedBytes: 300,
  loadAverage: [1, 0.5, 0.25],
};

const sampledAt = "2026-12-01T00:00:00.000Z";

test("the one disk a 1.0 agent reports is the one that holds the home folder", () => {
  const read = (disk: unknown) => decode({ ...readings, disk, sampledAt });
  const usage = { ...readings, sampledAt: DateTime.makeUnsafe(sampledAt) };

  assert.deepEqual<unknown>(read({ totalBytes: 100, freeBytes: 50, purgeableBytes: 10 }), {
    ...usage,
    disks: [{ name: "Disk", holdsHome: true, totalBytes: 100, freeBytes: 50, purgeableBytes: 10 }],
  });
  assert.deepEqual<unknown>(read(null), { ...usage, disks: [] });
});

test("keeps the first disks of a machine that reports more than a machine could have", () => {
  const disks = Array.from({ length: maximumDisks + 1 }, (_, index) => ({
    name: `/mnt/${index}`,
    holdsHome: index === 0,
    totalBytes: 100,
    freeBytes: 50,
    purgeableBytes: 10,
  }));

  const usage = decode({ ...readings, disks, sampledAt });

  assert.deepEqual(usage.disks, disks.slice(0, maximumDisks));
});

test("keeps a kind of network link that a newer agent reports", () => {
  const read = (networkLink: unknown) => decode({ ...readings, disks: [], networkLink, sampledAt });

  const wired = read({ type: "ethernet", bitsPerSecond: 2_500_000_000 }).networkLink;
  const newer = read({ type: "satellite", beams: 3 }).networkLink;

  assert.deepEqual(wired, { type: "ethernet", bitsPerSecond: 2_500_000_000 });
  assert.deepEqual(newer, { type: "satellite" });
  assert.equal(wired && knownLinkType(wired), "ethernet");
  assert.equal(newer && knownLinkType(newer), null);
});
