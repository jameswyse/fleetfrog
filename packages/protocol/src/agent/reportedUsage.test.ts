import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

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
