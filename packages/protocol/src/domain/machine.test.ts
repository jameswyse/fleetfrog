import { Schema } from "effect";
import { assert, describe, test } from "ubqtest";

import { SystemUsage } from "./machine.ts";

describe("SystemUsage", () => {
  test("reads disk usage reported before agents measured purgeable space", () => {
    const usage = Schema.decodeSync(Schema.toCodecJson(SystemUsage))({
      disk: { totalBytes: 1000, freeBytes: 400 },
      memoryUsedBytes: null,
      loadAverage: [0.5, 0.4, 0.3],
      sampledAt: "2026-10-10T00:00:00.000Z",
    });

    assert.deepEqual(usage.disk, { totalBytes: 1000, freeBytes: 400, purgeableBytes: 0 });
  });
});
