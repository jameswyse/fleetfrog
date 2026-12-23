import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { describeBalance, describeResets, describeWindow, tellApart } from "./limitsView.ts";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";

const pond = MachineId.make("00000000-0000-4000-8000-000000000001");
const kiln = MachineId.make("00000000-0000-4000-8000-000000000002");
const names = (machine: MachineId) => (machine === pond ? "Pond" : "Kiln");

function account(tool: AccountLimits["tool"], ...homes: AccountLimits["homes"]): AccountLimits {
  return { tool, plan: null, windows: [], readAt: DateTime.makeUnsafe(0), homes };
}

test("a window is named by its length, and by its model when it covers only one", () => {
  const window = (minutes: number | null, name: string | null = null) =>
    describeWindow({ minutes, name, usedPercent: 0, resetsAt: null });

  assert.deepEqual(
    [window(300), window(10_080), window(43_200), window(10_080, "Heron"), window(null)],
    ["5 hours", "Week", "30 days", "Week, Heron", "Limit"],
  );
});

test("resets are counted together and listed by kind, soonest first", () => {
  const now = 0;
  const hours = (count: number) => DateTime.makeUnsafe(count * 3_600_000);

  const { available, kinds } = describeResets(
    [
      { count: 1, name: "Full reset", expiresAt: hours(49) },
      { count: 1, name: "Heron reset", expiresAt: hours(72) },
      { count: 1, name: "Full reset", expiresAt: hours(5) },
      { count: 2, name: null, expiresAt: null },
    ],
    now,
  );

  assert.equal(available, 5);
  assert.deepEqual(
    kinds.map(({ name, expiries }) => [name, expiries.map(({ soon }) => soon)]),
    [
      ["Full reset", [true, false]],
      ["Heron reset", [false]],
    ],
  );
  assert.equal(kinds[0]?.expiries[0]?.text, "in 5 hrs");
});

test("a balance is never rounded up or shown as nothing while some is left", () => {
  const balance = (credits: number | null, unlimited = false) =>
    describeBalance({ balance: credits, unlimited, paying: false });

  assert.deepEqual(
    [balance(1240.9), balance(0.4), balance(null), balance(null, true)],
    ["1,240", "<1", "Available", "Unlimited"],
  );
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
