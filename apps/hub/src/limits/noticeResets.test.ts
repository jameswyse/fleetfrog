import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { noticeResets } from "./noticeResets.ts";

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
      "early, used more since than before it",
      reading(after(1), [weekly(5, friday)]),
      reading(after(3), [weekly(10, after(9))]),
      "early",
    ],
    [
      "of a limit without a reset time",
      reading(after(2), [weekly(60, null)]),
      reading(after(2, 10), [weekly(0, null)]),
      "unknown",
    ],
    [
      "of a limit that always resets a week from now",
      reading(after(2), [weekly(60, after(9))]),
      reading(after(2, 10), [weekly(0, after(9, 10))]),
      "scheduled",
    ],
    [
      "of a month",
      reading(after(3), [weekly(60, friday, monthly)]),
      reading(after(5), [weekly(5, after(34), monthly)]),
      "scheduled",
    ],
    [
      "on time, of a daily limit",
      reading(after(2), [weekly(60, after(3), { minutes: 24 * 60 })]),
      reading(after(3, 10), [weekly(0, after(4), { minutes: 24 * 60 })]),
      "scheduled",
    ],
    [
      "early, of a limit shorter than a day",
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

describe("a reset whose use is cleared hours after the next period began", () => {
  const stale = reading(after(4, 137), [weekly(45, nextFriday)]);

  test("came when that period began", () => {
    const cleared = reading(after(4, 147), [weekly(0, nextFriday)]);

    assert.deepEqual(noticeResets(stale, cleared), [
      {
        plan: "pro",
        name: null,
        minutes: week,
        usedPercent: 45,
        kind: "scheduled",
        dueAt: friday,
        lastReadAt: after(4, 137),
        noticedAt: after(4, 147),
      },
    ]);
  });

  test("was early when the limit started again", () => {
    const restarted = reading(after(4, 147), [weekly(0, after(11, 145))]);

    assert.deepEqual(noticeResets(stale, restarted), [
      {
        plan: "pro",
        name: null,
        minutes: week,
        usedPercent: 45,
        kind: "early",
        dueAt: nextFriday,
        lastReadAt: after(4, 137),
        noticedAt: after(4, 147),
      },
    ]);
  });

  test("came when that period began, however long the next reading took", () => {
    assert.deepEqual(
      noticeResets(stale, reading(after(6), [weekly(0, nextFriday)])).map(({ kind, dueAt }) => ({
        kind,
        dueAt,
      })),
      [{ kind: "scheduled", dueAt: friday }],
    );
  });

  test("was a saved reset when one was spent", () => {
    assert.deepEqual(
      noticeResets(
        { ...stale, resets: [saved(after(20))] },
        reading(after(4, 147), [weekly(0, nextFriday)], { resets: [] }),
      ).map(({ kind, dueAt }) => ({ kind, dueAt })),
      [{ kind: "saved", dueAt: nextFriday }],
    );
  });

  test("was early once the period was well under way", () => {
    assert.deepEqual(
      noticed(
        reading(after(4, 8 * 60), [weekly(45, nextFriday)]),
        reading(after(4, 8 * 60 + 10), [weekly(0, nextFriday)]),
      ),
      [{ kind: "early", usedPercent: 45 }],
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
      "a limit that always resets a week from now, used more",
      reading(after(2), [weekly(20, after(9))]),
      reading(after(2, 10), [weekly(22, after(9, 10))]),
    ],
    [
      "a limit that always resets a week from now, used slightly less",
      reading(after(2), [weekly(60, after(9))]),
      reading(after(2, 10), [weekly(59, after(9, 10))]),
    ],
    [
      "a reset time that moves after the use was cleared",
      reading(after(4, 5), [weekly(1, friday)]),
      reading(after(4, 15), [weekly(2, nextFriday)]),
    ],
    [
      "a short limit without a reset time",
      reading(after(2), [weekly(60, null, session)]),
      reading(after(2, 10), [weekly(0, null, session)]),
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
    assert.equal(kindWith([saved(after(20))], []), "saved");
  });

  test("isn't blamed when none is gone, it may have expired or Codex didn't say", () => {
    assert.equal(kindWith([saved(after(20))], [saved(after(20))]), "early");
    assert.equal(kindWith([saved(after(2, 5))], []), "early");
    assert.equal(kindWith([saved(null, 2)], []), "early");
    assert.equal(kindWith(undefined, []), "early");
    assert.equal(kindWith([saved(after(20))], undefined), "early");
  });

  test("isn't blamed for a reset that was due", () => {
    assert.equal(kindWith([saved(after(20))], [], after(4, 5)), "scheduled");
  });
});
