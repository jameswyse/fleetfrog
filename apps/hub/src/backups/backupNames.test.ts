import { randomUUID } from "node:crypto";

import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { backupNames } from "./backupNames.ts";

test("only this installation's oldest backups in this folder expire", () => {
  const installation = randomUUID();
  const names = backupNames("garden", installation);

  const [first, second, third] = [20, 21, 22].map((day) =>
    names.startedAt(DateTime.makeUnsafe(`2026-12-${day}T03:05:12.250Z`)),
  );

  assert(first && second && third);
  assert.equal(first, `garden/fleetfrog-${installation}-20261220T030512250Z.tar`);

  const others = [
    `garden/fleetfrog-${randomUUID()}-20250101T000000000Z.tar`,
    `garden/fleetfrog-${installation}-notes.tar`,
    `garden/fleetfrog-${installation}-20251332T000000000Z.tar`,
    `garden/fleetfrog-${installation}-20260230T000000000Z.tar`,
    `garden/fleetfrog-${installation}-20261131T000000000Z.tar`,
    `fleetfrog-${installation}-20250101T000000000Z.tar`,
    "garden/seeds.txt",
  ];

  const keys = [...others, second, third, first];

  const expired = (newest: string, keep: number) =>
    names.expired(keys, newest, {
      keep,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
      keepYearly: 0,
      timeZone: "Australia/Brisbane",
    });

  assert.deepEqual(expired(third, 2), [first]);
  assert.deepEqual(expired(third, 1), [second, first]);
  assert.deepEqual(expired(third, 3), []);
  assert.deepEqual(expired(first, 1), [third, second]);
});

test("encrypted and plain backups count together", () => {
  const names = backupNames(null, randomUUID());

  const [plain, encrypted, newest] = [20, 21, 22].map((day) =>
    names.startedAt(DateTime.makeUnsafe(`2026-12-${day}T03:05:12.250Z`), day > 20),
  );

  assert(plain && encrypted && newest);
  assert.match(encrypted, /\.tar\.age$/);

  const retention = { keep: 2, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };

  assert.deepEqual(
    names.expired([plain, encrypted, newest], newest, { ...retention, timeZone: "UTC" }),
    [plain],
  );
});

test("days begin at midnight in the schedule's time zone", () => {
  const names = backupNames(null, randomUUID());

  const [beforeMidnight, afterMidnight] = ["2026-12-20T13:30:00Z", "2026-12-20T14:30:00Z"].map(
    (time) => names.startedAt(DateTime.makeUnsafe(time)),
  );

  assert(beforeMidnight && afterMidnight);

  const expiredIn = (timeZone: string) =>
    names.expired([beforeMidnight, afterMidnight], afterMidnight, {
      keep: 1,
      keepDaily: 2,
      keepWeekly: 0,
      keepMonthly: 0,
      keepYearly: 0,
      timeZone,
    });

  assert.deepEqual(expiredIn("Australia/Brisbane"), []);
  assert.deepEqual(expiredIn("UTC"), [beforeMidnight]);
});

test("an unproven backup never takes a good one's place, and goes once it's older than all of them", () => {
  const names = backupNames("garden", randomUUID());

  const [good, unproven, newest] = [18, 19, 20].map((day) =>
    names.startedAt(DateTime.makeUnsafe(`2026-12-${day}T03:05:12.250Z`)),
  );

  assert(good !== undefined && unproven !== undefined && newest !== undefined);

  const expired = (keep: number, listed = [good, unproven, newest]) =>
    names.expired(
      listed,
      newest,
      { keep, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0, timeZone: "UTC" },
      new Set([unproven]),
    );

  assert.deepEqual(expired(2), []);
  assert.deepEqual(expired(1), [unproven, good]);
  assert.deepEqual(expired(1, [good, newest]), [unproven, good]);
});
