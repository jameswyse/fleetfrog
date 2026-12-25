import { Array, DateTime } from "effect";
import { assert, test } from "ubqtest";

import { backupsOnceFull, keptBackups } from "./keptBackups.ts";

import type { BackupRetention } from "./backup.ts";

const nothing = { keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };

const kept = (times: ReadonlyArray<string>, retention: BackupRetention) =>
  [
    ...keptBackups(
      times.map((time) => ({ time, startedAt: DateTime.makeUnsafe(time) })),
      retention,
    ),
  ].map(({ time }) => time);

const daily = (newest: string, count: number) =>
  Array.makeBy(count, (days) =>
    DateTime.makeUnsafe(newest).pipe(DateTime.subtract({ days }), DateTime.formatIsoDateUtc),
  );

test("each period keeps its newest backup, and one backup can stand for several periods", () => {
  assert.deepEqual(
    kept(daily("2026-12-31", 800), {
      keep: 1,
      keepDaily: 3,
      keepWeekly: 3,
      keepMonthly: 3,
      keepYearly: 3,
    }),
    [
      "2026-12-31",
      "2026-12-30",
      "2026-12-29",
      "2026-12-27",
      "2026-12-20",
      "2026-11-30",
      "2026-10-31",
      "2025-12-31",
      "2024-12-31",
    ],
  );
});

test("a week that crosses New Year is one week", () => {
  assert.deepEqual(
    kept(["2027-01-03", "2026-12-31", "2026-12-28", "2026-12-27"], {
      ...nothing,
      keep: 1,
      keepWeekly: 2,
    }),
    ["2027-01-03", "2026-12-27"],
  );
});

test("days without a backup don't use up the number to keep", () => {
  assert.deepEqual(
    kept(["2026-12-31", "2026-08-02", "2026-08-01", "2025-03-04"], {
      ...nothing,
      keep: 1,
      keepDaily: 3,
    }),
    ["2026-12-31", "2026-08-02", "2026-08-01"],
  );
});

test("extra backups made on one day don't push out earlier days", () => {
  const today = ["2026-12-31T15:00:00Z", "2026-12-31T14:00:00Z", "2026-12-31T03:00:00Z"];

  assert.deepEqual(
    kept([...today, "2026-12-30T03:00:00Z", "2026-12-29T03:00:00Z"], {
      ...nothing,
      keep: 1,
      keepDaily: 3,
    }),
    ["2026-12-31T15:00:00Z", "2026-12-30T03:00:00Z", "2026-12-29T03:00:00Z"],
  );
});

test("deleting after every backup leaves the same files as deciding once at the end", () => {
  const retention = { keep: 2, keepDaily: 5, keepWeekly: 4, keepMonthly: 5, keepYearly: 2 };
  const oldestFirst = daily("2026-12-17", 900).toReversed();

  let left: ReadonlyArray<string> = [];

  for (const made of oldestFirst) {
    left = kept([made, ...left].toSorted().toReversed(), retention);
  }

  assert.deepEqual(left.toSorted(), kept(oldestFirst.toReversed(), retention).toSorted());
});

test("the page can say how many files a schedule ends up with and how far back they go", () => {
  const usual = { keep: 3, keepDaily: 7, keepWeekly: 4, keepMonthly: 6, keepYearly: 0 };
  assert.deepEqual(backupsOnceFull("day", usual), { count: 14, hours: 153 * 24 });
  assert.deepEqual(backupsOnceFull("day", { ...nothing, keep: 7 }), { count: 7, hours: 6 * 24 });
  assert.deepEqual(backupsOnceFull("Monday", { ...nothing, keep: 7 }), {
    count: 7,
    hours: 42 * 24,
  });
  assert.deepEqual(backupsOnceFull("day", { ...nothing, keep: 1 }), { count: 1, hours: 0 });
  assert.deepEqual(backupsOnceFull("6 hours", { ...nothing, keep: 2 }), { count: 2, hours: 6 });
  assert.deepEqual(backupsOnceFull("Monday", { ...nothing, keep: 1, keepDaily: 3 }), {
    count: 3,
    hours: 14 * 24,
  });
  assert.deepEqual(backupsOnceFull("6 hours", { ...nothing, keep: 1, keepDaily: 2 }), {
    count: 2,
    hours: 24,
  });
  assert.deepEqual(backupsOnceFull("day", { ...nothing, keep: 1, keepYearly: 50 }), {
    count: 50,
    hours: 17_897 * 24,
  });
});
