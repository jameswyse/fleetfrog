import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  describeAvailableResets,
  describeBalance,
  describeRunOut,
  describeSpending,
  describeWindow,
  paceWhenRead,
  tellApart,
} from "./limitsView.ts";

import type { AccountLimits, LimitWindow } from "@fleetfrog/protocol/domain/limits";

const pond = MachineId.make("00000000-0000-4000-8000-000000000001");
const kiln = MachineId.make("00000000-0000-4000-8000-000000000002");
const names = (machine: MachineId) => (machine === pond ? "Pond" : "Kiln");

function account(tool: AccountLimits["tool"], ...homes: AccountLimits["homes"]): AccountLimits {
  return { tool, plan: null, windows: [], readAt: DateTime.makeUnsafe(0), check: "ready", homes };
}

test("a window is named by its length, and by its model when it covers only one", () => {
  const window = (minutes: number | null, name: string | null = null) =>
    describeWindow({ minutes, name, usedPercent: 0, resetsAt: null });

  assert.deepEqual(
    [window(300), window(10_080), window(43_200), window(10_080, "Heron"), window(null)],
    ["5 hours", "Week", "30 days", "Week, Heron", "Limit"],
  );
});

const hourMillis = 3_600_000;

function paceAfter(hoursPassed: number, usedPercent: number, window: Partial<LimitWindow> = {}) {
  const pace = paceWhenRead(
    {
      minutes: 600,
      name: null,
      usedPercent,
      resetsAt: DateTime.makeUnsafe(10 * hourMillis),
      ...window,
    },
    DateTime.makeUnsafe(hoursPassed * hourMillis),
    hoursPassed * hourMillis,
  );

  return (
    pace && {
      passed: pace.passed,
      runsOutAfterHours: pace.runsOutAt && DateTime.toEpochMillis(pace.runsOutAt) / hourMillis,
    }
  );
}

test("a limit is predicted to run out only when more of it is used than time has passed", () => {
  assert.deepEqual(paceAfter(4, 80), { passed: 0.4, runsOutAfterHours: 5 });
  assert.deepEqual(paceAfter(4, 40.4), { passed: 0.4, runsOutAfterHours: null });
  assert.deepEqual(paceAfter(4, 10), { passed: 0.4, runsOutAfterHours: null });
});

test("nothing is predicted in the first tenth of a period", () => {
  assert.deepEqual(paceAfter(0.5, 20), { passed: 0.05, runsOutAfterHours: null });
  assert.deepEqual(paceAfter(1, 20), { passed: 0.1, runsOutAfterHours: 5 });
});

test("a limit has no pace when it is used up or its place in the period is unknown", () => {
  assert.equal(paceAfter(4, 100), null);
  assert.equal(paceAfter(4, 50, { minutes: null }), null);
  assert.equal(paceAfter(4, 50, { minutes: 0 }), null);
  assert.equal(paceAfter(4, 50, { resetsAt: null }), null);
  assert.equal(paceAfter(-0.1, 50), null);
  assert.equal(paceAfter(10, 50), null);
});

test("when a limit runs out is rounded down, so it never reads later than the prediction", () => {
  const runsOutIn = (minutes: number) =>
    describeRunOut(DateTime.makeUnsafe(minutes * 60_000), 0, "about ");

  assert.equal(runsOutIn(9), "Runs out soon");
  assert.match(runsOutIn(19), /about 10 min/);
  assert.match(runsOutIn(59), /about 50 min/);
  assert.match(runsOutIn(119), /about 1\.5 hr/);
  assert.match(runsOutIn(23 * 60 + 59), /about 23\.5 hr/);
  assert.equal(runsOutIn(0), "May have run out");

  const wholeHour = new Date(2026, 5, 3, 11).getTime();
  const beforeNextHour = DateTime.makeUnsafe(wholeHour + 59 * 60_000);
  const twoDaysEarlier = wholeHour - 48 * hourMillis;

  assert.equal(
    describeRunOut(beforeNextHour, twoDaysEarlier, "about "),
    describeRunOut(DateTime.makeUnsafe(wholeHour), twoDaysEarlier, "about "),
  );
});

test("each reset is listed soonest first, and any without details are counted apart", () => {
  const hours = (count: number) => DateTime.makeUnsafe(count * 3_600_000);

  const { available, detailed, undetailed } = describeAvailableResets(
    [
      { count: 1, name: "Lasting reset", expiresAt: null },
      { count: 1, name: "Full reset", expiresAt: hours(49) },
      { count: 1, name: "Heron reset", expiresAt: hours(47) },
      { count: 2, name: null, expiresAt: null },
    ],
    0,
  );

  assert.deepEqual([available, undetailed], [5, 2]);
  assert.deepEqual(
    detailed.map(({ name, expiry }) => [name, expiry?.soon]),
    [
      ["Heron reset", true],
      ["Full reset", false],
      ["Lasting reset", undefined],
    ],
  );
});

test("a balance is never rounded up or shown as nothing while some is left", () => {
  const balance = (credits: number | null, unlimited = false) =>
    describeBalance({ balance: credits, unlimited, paying: false });

  assert.deepEqual(
    [balance(1240.9), balance(0.4), balance(null), balance(null, true)],
    ["1,240", "<1", "Available", "Unlimited"],
  );
});

test("spending never makes one currency look like another", () => {
  const spent = (currency: string) => describeSpending({ used: 12.5, limit: null, currency }).spent;

  assert.equal(new Set(["USD", "AUD", "CAD"].map(spent)).size, 3);
});

test("spending names its limit when it has one", () => {
  const note = (limit: number | null) => describeSpending({ used: 0, limit, currency: "USD" }).note;

  assert.equal(note(null), "Pay as you go");
  assert.match(note(50), /^Pay as you go, \D+50\.00 limit$/);
});

test("accounts of one agent are told apart by computer, then by folder", () => {
  const personal = account("codex", { machine: pond, home: "/pond/.codex" });

  const shared = account(
    "codex",
    { machine: kiln, home: "/kiln/.codex" },
    { machine: pond, home: "/pond/.codex-work" },
  );

  const work = account("codex", { machine: pond, home: "/pond/.codex-work" });
  const claude = account("claude-code", { machine: pond, home: "/pond/.claude" });

  const labels = (accounts: readonly AccountLimits[]) =>
    accounts.map((one) => tellApart(one, accounts, names));

  assert.deepEqual(labels([claude, personal]), [null, null]);
  assert.deepEqual(labels([claude, personal, shared]), [null, "Pond", "Kiln, Pond"]);
  assert.deepEqual(labels([personal, work]), ["Pond .codex", "Pond .codex-work"]);
});
