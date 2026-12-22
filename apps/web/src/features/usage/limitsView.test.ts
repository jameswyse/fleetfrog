import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { describeWindow, tellApart } from "./limitsView.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";

const pond = MachineId.make("00000000-0000-4000-8000-000000000001");
const kiln = MachineId.make("00000000-0000-4000-8000-000000000002");
const names = (machine: MachineId) => (machine === pond ? "Pond" : "Kiln");

function account(tool: HistoryTool, ...homes: AccountLimits["homes"]): AccountLimits {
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
