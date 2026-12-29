import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  accountRows,
  type AccountState,
  describeAvailableResets,
  describeBalance,
  describePastReset,
  describeRunOut,
  describeReset,
  describeSpending,
  readingStatus,
  tellApart,
} from "./limitsView.ts";

import type { AccountLimits, PastReset } from "@fleetfrog/protocol/domain/limits";

const pond = MachineId.make("00000000-0000-4000-8000-000000000001");
const kiln = MachineId.make("00000000-0000-4000-8000-000000000002");
const names = (machine: MachineId) => (machine === pond ? "Pond" : "Kiln");

function account(tool: AccountLimits["tool"], ...homes: AccountLimits["homes"]): AccountLimits {
  return {
    key: homes[0].home,
    tool,
    plan: null,
    windows: [],
    readAt: DateTime.makeUnsafe(0),
    pastResets: [],
    check: "ready",
    homes,
  };
}

test("Grok Build readings stay current for two hourly checks", () => {
  const grok = account("grok-build", { machine: pond, home: "/pond/.grok" });

  const statusAt = (minutes: number) =>
    readingStatus(grok, { now: minutes * 60_000, hubUnavailable: false, outcome: grok.check });

  assert.equal(statusAt(119).muted, false);
  assert.equal(statusAt(120).muted, true);
});

test("resets count down inside a day and stop at the reset time", () => {
  const reset = (seconds: number) =>
    describeReset(
      {
        name: null,
        minutes: 300,
        usedPercent: 12,
        resetsAt: DateTime.makeUnsafe(seconds * 1000),
      },
      0,
    );

  assert.equal(reset(9300).text, "Resets in 2 hours 35 minutes");
  assert.equal(reset(3660).text, "Resets in 1 hour 1 minute");
  assert.equal(reset(60).text, "Resets in 1 minute");
  assert.equal(reset(30).text, "Resets now");
  assert.equal(reset(0).over, true);
  assert.notEqual(reset(3 * 86400).text, reset(10 * 86400).text);
  assert.match(reset(86400).text ?? "", /^Resets (?!in )/);
});

test("when a limit runs out is rounded down, so it never reads later than the prediction", () => {
  const runsOutIn = (minutes: number) => describeRunOut(DateTime.makeUnsafe(minutes * 60_000), 0);

  assert.equal(runsOutIn(9), "Runs out soon");
  assert.match(runsOutIn(19), /about 10 min/);
  assert.match(runsOutIn(59), /about 50 min/);
  assert.match(runsOutIn(119), /about 1\.5 hr/);
  assert.match(runsOutIn(23 * 60 + 59), /about 23\.5 hr/);
  assert.equal(runsOutIn(0), "May have run out");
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
    [balance(1240.9), balance(0.4), balance(0), balance(null), balance(null, true)],
    ["1,240", "<1", "0", "Available", "Unlimited"],
  );
});

test("spending never makes one currency look like another", () => {
  const spent = (currency: string) => describeSpending({ used: 12.5, limit: null, currency }).spent;

  assert.equal(new Set(["USD", "AUD", "CAD"].map(spent)).size, 3);
});

test("spending shows only the part of a known cap still available", () => {
  const spending = (limit: number | null) =>
    describeSpending({ used: 12.5, limit, currency: "USD" });

  assert.equal(spending(null).left, null);
  assert.match(spending(50).left ?? "", /37\.50$/);
  assert.match(spending(10).left ?? "", /\D0\.00$/);
});

test("a new model window leaves the existing reset control in place through rollover", () => {
  const plan = account("codex", { machine: pond, home: "/pond/.codex" });

  const read = (times: number[], previous: readonly AccountState[]) => {
    const windows = times.map((at) => ({
      minutes: 10_080,
      name: "Review",
      usedPercent: 24,
      resetsAt: DateTime.makeUnsafe(at),
    }));

    return accountRows([{ ...plan, windows }], previous).map(({ state }) => state);
  };

  const first = read([1000], []);
  const inserted = read([2000, 1000], first);
  const renewed = read([2000, 3000], inserted);

  assert.deepEqual(
    inserted.flatMap(({ windows }) => windows.map((w) => w.slot)),
    [1, 0],
  );
  assert.deepEqual(
    renewed.flatMap(({ windows }) => windows.map((w) => w.slot)),
    [1, 0],
  );
});

test("accounts of one agent are told apart by folder without listing machines", () => {
  const personal = account("codex", { machine: pond, home: "/pond/.codex" });

  const shared = account(
    "codex",
    { machine: kiln, home: "/kiln/.codex" },
    { machine: pond, home: "/pond/.codex-work" },
  );

  const work = account("codex", { machine: pond, home: "/pond/.codex-work" });
  const sameFolder = account("codex", { machine: pond, home: "/nest/.codex" });
  const claude = account("claude-code", { machine: pond, home: "/pond/.claude" });

  const labels = (accounts: readonly AccountLimits[]) => tellApart(accounts, names);

  assert.deepEqual(labels([claude, personal]), [null, null]);
  assert.deepEqual(labels([claude, personal, shared]), [null, "pond/.codex", "kiln/.codex"]);
  assert.deepEqual(labels([personal, sameFolder]), ["pond/.codex", "nest/.codex"]);
  assert.deepEqual(labels([personal, work]), [".codex", ".codex-work"]);

  const crossed = [
    account("codex", ...personal.homes, { machine: kiln, home: "/pond/.codex-work" }),
    account("codex", ...work.homes, { machine: kiln, home: "/pond/.codex" }),
  ];

  assert.deepEqual(labels(crossed), ["Pond · .codex", "Pond · .codex-work"]);

  const other = account("codex", { machine: kiln, home: "/pond/.codex" });
  assert.deepEqual(
    tellApart([personal, other], () => "Bench"),
    ["Bench · .codex · 1", "Bench · .codex · 2"],
  );

  const twin = account("codex", { machine: kiln, home: "/kiln/.codex" });

  assert.equal(tellApart([personal, twin], () => "Pond")[0], "pond/.codex");
});

const weekly = { name: null, minutes: 7 * 24 * 60, usedPercent: 63 };

const reset: PastReset = {
  kind: "early",
  dueAt: DateTime.makeUnsafe("2026-06-13T12:00:00Z"),
  lastReadAt: DateTime.makeUnsafe("2026-06-10T11:00:00Z"),
  noticedAt: DateTime.makeUnsafe("2026-06-10T12:00:00Z"),
  limits: [weekly],
};

test("a past reset says how early it was only when the readings pin it down", () => {
  const timing = (fields: Partial<PastReset>) => describePastReset({ ...reset, ...fields }).timing;

  assert.equal(timing({}), "3 days early");
  assert.equal(timing({ lastReadAt: DateTime.makeUnsafe("2026-06-10T04:00:00Z") }), "Early");

  const soon = { dueAt: DateTime.makeUnsafe("2026-06-10T14:00:00Z") };

  assert.equal(timing(soon), "Early");
  assert.equal(
    timing({ ...soon, lastReadAt: DateTime.makeUnsafe("2026-06-10T11:50:00Z") }),
    "2 hours early",
  );
  assert.equal(timing({ dueAt: null }), "Early");
  assert.equal(timing({ kind: "saved" }), "Saved reset used");
  assert.equal(timing({ kind: "scheduled" }), null);
  assert.equal(timing({ kind: "unknown", dueAt: null }), null);
});

test("a past reset shows what was left of each limit, and names all but the plain weekly one", () => {
  const { left } = describePastReset({
    ...reset,
    limits: [
      weekly,
      { ...weekly, name: "Fable", usedPercent: 99.6 },
      { name: null, minutes: 300, usedPercent: 100 },
    ],
  });

  assert.deepEqual(left, ["37% left", "Fable <1%", "5 hours 0%"]);
});

test("a scheduled reset is dated when it was due, and others across the days they may have happened", () => {
  const noonOn = (day: number) => DateTime.makeUnsafe(new Date(2026, 5, day, 12));

  const dated = (kind: PastReset["kind"], lastRead: number, noticed: number, due: number) =>
    describePastReset({
      ...reset,
      kind,
      dueAt: noonOn(due),
      lastReadAt: noonOn(lastRead),
      noticedAt: noonOn(noticed),
    }).day;

  assert.match(dated("early", 10, 10, 13), /^\D*10\D*$/);
  assert.match(dated("scheduled", 7, 10, 8), /^\D*8\D*$/);
  assert.match(dated("scheduled", 7, 10, 11), /7.*10/);
  assert.match(dated("early", 7, 10, 8), /7.*10/);
  assert.match(dated("saved", 7, 10, 8), /7.*10/);
});
