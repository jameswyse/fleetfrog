import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { diskTrend } from "./diskTrend.ts";

const gigabyte = 1e9;

const backups = {
  name: "backups",
  holdsHome: false,
  totalBytes: 1000 * gigabyte,
  freeBytes: 100 * gigabyte,
  purgeableBytes: 0,
};

const start = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

const hourly = (hours: number, usedGigabytes: (day: number) => number) => [
  {
    name: "backups",
    readings: Array.from({ length: hours }, (_, hour) => ({
      at: DateTime.add(start, { hours: hour }),
      usedBytes: usedGigabytes(hour / 24) * gigabyte,
    })),
  },
];

test("a disk that fills a little every day says when it will be full", () => {
  const trend = diskTrend(
    backups,
    hourly(169, (day) => 830 + 10 * day),
  );

  assert.equal(trend?.days, 7);
  assert.equal(Math.round((trend?.addedBytes ?? 0) / gigabyte), 70);
  assert.equal(Math.round(trend?.daysUntilFull ?? 0), 10);
});

test("a single large copy counts as change, and doesn't predict a full disk whenever it happened", () => {
  for (const copiedAfter of [0.5, 1, 2.2, 3.5, 5, 6.5]) {
    const trend = diskTrend(
      backups,
      hourly(169, (day) => (day < copiedAfter ? 700 : 900)),
    );

    assert.equal((trend?.addedBytes ?? 0) / gigabyte, 200);
    assert.equal(trend?.daysUntilFull, null);
  }
});

test("a disk that was just cleaned up, or is already full, predicts nothing", () => {
  const cleaned = diskTrend(
    { ...backups, freeBytes: 185 * gigabyte },
    hourly(169, (day) => 830 + 10 * day),
  );

  const full = diskTrend(
    { ...backups, freeBytes: 0 },
    hourly(169, (day) => 930 + 10 * day),
  );

  assert.equal((cleaned?.addedBytes ?? 0) / gigabyte, -15);
  assert.equal(cleaned?.daysUntilFull, null);
  assert.equal(full?.daysUntilFull, null);
});

test("a nightly build that comes and goes predicts nothing", () => {
  const trend = diskTrend(
    backups,
    hourly(160, (day) => (day % 1 > 0.5 ? 890 : 850)),
  );

  assert.equal(trend?.daysUntilFull, null);
});

test("a disk that empties, or fills too slowly to matter, predicts nothing", () => {
  const emptying = diskTrend(
    backups,
    hourly(169, (day) => 970 - 10 * day),
  );

  const slow = diskTrend(
    backups,
    hourly(169, (day) => 893 + day),
  );

  assert.equal(Math.round((emptying?.addedBytes ?? 0) / gigabyte), -70);
  assert.equal(emptying?.daysUntilFull, null);
  assert.equal(slow?.daysUntilFull, null);
});

test("a change too small to matter counts as none", () => {
  assert.equal(
    diskTrend(
      backups,
      hourly(169, (day) => 900 + day / 10),
    )?.addedBytes,
    0,
  );
});

test("a prediction needs four whole days of history", () => {
  const after = (hours: number) =>
    diskTrend(
      backups,
      hourly(hours + 1, (day) => 850 + 10 * day),
    )?.daysUntilFull ?? null;

  assert.equal(after(95), null);
  assert.equal(Math.round(after(96) ?? 0), 10);
});

test("a short history shows its own length without a prediction, and a disk without one shows nothing", () => {
  const twoDays = diskTrend(
    backups,
    hourly(49, (day) => 880 + 10 * day),
  );

  assert.equal(twoDays?.days, 2);
  assert.equal(twoDays?.daysUntilFull, null);
  assert.equal(
    diskTrend(
      backups,
      hourly(6, () => 900),
    ),
    null,
  );
  assert.equal(
    diskTrend(
      { ...backups, name: "crates" },
      hourly(169, () => 900),
    ),
    null,
  );
});
