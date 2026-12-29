import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { isOutOfOrder, noticeResets } from "./noticeResets.ts";

import type { LimitWindow } from "@fleetfrog/protocol/domain/limits";

import type { ComparedReading } from "./noticeResets.ts";

const week = 7 * 24 * 60;
const monday = DateTime.makeUnsafe("2026-06-01T00:00:00Z");
const after = (days: number, minutes = 0) => DateTime.add(monday, { days, minutes });

const weekly = (
  usedPercent: number,
  resetsAt: DateTime.Utc | null,
  fields: Partial<LimitWindow> = {},
): LimitWindow => ({ minutes: week, name: null, usedPercent, resetsAt, ...fields });

const reading = <const Windows extends readonly LimitWindow[]>(
  readAt: DateTime.Utc,
  windows: Windows,
  fields: Partial<ComparedReading> = {},
) => ({ plan: "pro", readAt, ...fields, windows });

const friday = after(4);
const nextFriday = after(11);
const monthly = { minutes: null, name: "Month" };
const session = { minutes: 300 };
const saved = (expiresAt: DateTime.Utc | null, count = 1) => ({ count, name: null, expiresAt });

const noticed = (before: ComparedReading, next: ComparedReading) =>
  noticeResets(before, next).map(({ kind, usedPercent }) => ({ kind, usedPercent }));

describe("a reset", () => {
  test("says how much was used, when it was due and the readings it happened between", () => {
    const before = reading(after(2), [weekly(60, friday)]);
    const next = reading(after(2, 10), [weekly(0, after(9, 5))]);

    assert.deepEqual(noticeResets(before, next), [
      {
        plan: "pro",
        name: null,
        minutes: week,
        usedPercent: 60,
        kind: "early",
        dueAt: friday,
        lastReadAt: after(2),
        noticedAt: after(2, 10),
      },
    ]);
  });

  for (const [name, before, next, kind] of [
    [
      "on time, used more since than before it",
      reading(after(3), [weekly(10, friday)]),
      reading(after(8), [weekly(45, nextFriday)]),
      "scheduled",
    ],
    [
      "a few minutes before it was due",
      reading(after(4, -10), [weekly(60, friday)]),
      reading(after(4, -1), [weekly(0, nextFriday)]),
      "scheduled",
    ],
    [
      "on time, with no new period until the limit is used again",
      reading(after(4, -5), [weekly(2, friday)]),
      reading(after(4, 5), [weekly(0, null)]),
      "scheduled",
    ],
    [
      "on time, after a reading that still had the old period",
      reading(after(4, 5), [weekly(3, friday)]),
      reading(after(4, 15), [weekly(1, nextFriday)]),
      "scheduled",
    ],
    [
      "early, keeping the time of the next one",
      reading(after(2), [weekly(60, friday)]),
      reading(after(2, 10), [weekly(1, friday)]),
      "early",
    ],
    [
      "early, with every computer off until after it was due",
      reading(after(1), [weekly(60, friday)]),
      reading(after(5), [weekly(20, after(9))]),
      "early",
    ],
    [
      "of a month",
      reading(after(3), [weekly(60, friday, monthly)]),
      reading(after(5), [weekly(5, after(34), monthly)]),
      "scheduled",
    ],
    [
      "early, of a limit shorter than a week",
      reading(after(2), [weekly(60, after(2, 120), session)]),
      reading(after(2, 10), [weekly(0, after(2, 305), session)]),
      "early",
    ],
  ] as const) {
    test(name, () => {
      assert.deepEqual(noticed(before, next), [
        { kind, usedPercent: before.windows[0].usedPercent },
      ]);
    });
  }

  test("is noticed for each limit that reset", () => {
    const heron = { name: "Heron" };

    assert.deepEqual(
      noticed(
        reading(after(2), [weekly(60, friday), weekly(30, friday, heron)]),
        reading(after(2, 10), [weekly(60, friday), weekly(0, after(9), heron)]),
      ),
      [{ kind: "early", usedPercent: 30 }],
    );
  });
});

describe("no reset", () => {
  const before = reading(after(2), [weekly(60, friday)]);

  for (const [name, from, next] of [
    ["a small correction", before, reading(after(2, 10), [weekly(57, friday)])],
    ["a doubled allowance", before, reading(after(2, 10), [weekly(30, friday)])],
    [
      "a reset time that moves by seconds",
      before,
      reading(after(2, 10), [weekly(60, DateTime.add(friday, { seconds: 40 }))]),
    ],
    ["a changed plan", before, reading(after(2, 10), [weekly(0, after(9))], { plan: "plus" })],
    ["a limit that disappears", before, reading(after(2, 10), [])],
    ["a limit that appears", reading(after(2), []), reading(after(2, 10), before.windows)],
    [
      "an unused limit whose period starts when it is next used",
      reading(after(2), [weekly(0, after(9))]),
      reading(after(2, 10), [weekly(0, after(9, 10))]),
    ],
    [
      "a limit that rolls with use",
      reading(after(3), [weekly(60, friday)]),
      reading(after(4, 10), [weekly(55, after(4, 30))]),
    ],
    [
      "a rolling limit used up to its reset time",
      reading(after(2), [weekly(20, after(9))]),
      reading(after(2, 10), [weekly(22, after(9, 10))]),
    ],
    [
      "a limit that has no reset time",
      reading(after(2), [weekly(60, null)]),
      reading(after(2, 10), [weekly(0, null)]),
    ],
    [
      "a short limit that resets on time",
      reading(after(2), [weekly(60, after(2, 5), session)]),
      reading(after(2, 10), [weekly(0, after(2, 305), session)]),
    ],
    [
      "two limits that can't be told apart",
      reading(after(2), [weekly(5, friday), weekly(60, friday)]),
      reading(after(2, 10), [weekly(5, friday), weekly(60, friday)]),
    ],
  ] as const) {
    test(name, () => {
      assert.deepEqual(noticeResets(from, next), []);
    });
  }
});

describe("a saved reset", () => {
  const kindWith = (
    before: ComparedReading["resets"],
    next: ComparedReading["resets"],
    readAt = after(2, 10),
  ) =>
    noticeResets(
      reading(after(2), [weekly(60, friday)], before && { resets: before }),
      reading(readAt, [weekly(0, DateTime.add(readAt, { days: 7 }))], next && { resets: next }),
    )[0]?.kind;

  test("was spent when one that hadn't expired is gone", () => {
    assert.equal(kindWith([saved(after(20)), saved(after(30))], [saved(after(30))]), "saved");
    assert.equal(kindWith([saved(after(20))], undefined), "saved");
  });

  test("isn't blamed when none is gone or it may have expired", () => {
    assert.equal(kindWith([saved(after(20))], [saved(after(20))]), "early");
    assert.equal(kindWith([saved(after(2, 5))], undefined), "early");
    assert.equal(kindWith([saved(null, 2)], undefined), "early");
    assert.equal(kindWith(undefined, undefined), "early");
  });

  test("isn't blamed for a reset that was due", () => {
    assert.equal(kindWith([saved(after(20))], undefined, after(4, 5)), "scheduled");
  });
});

describe("a reading is out of order", () => {
  const known = reading(after(2, 10), [weekly(2, after(9))]);

  test("when it is no newer than the last one", () => {
    assert(isOutOfOrder(known, reading(after(2, 10), known.windows)));
    assert(isOutOfOrder(known, reading(after(2), [weekly(60, friday)])));
  });

  test("when it arrives later but is still in the period before", () => {
    assert(isOutOfOrder(known, reading(after(2, 11), [weekly(60, friday)])));
  });

  test("but not when the earlier time is still there hours later, or the plan changed", () => {
    assert(!isOutOfOrder(known, reading(after(2, 200), [weekly(3, friday)])));
    assert(!isOutOfOrder(known, reading(after(2, 20), [weekly(3, friday)], { plan: "plus" })));
    assert(!isOutOfOrder(known, reading(after(2, 20), [weekly(3, after(9))])));
  });
});
