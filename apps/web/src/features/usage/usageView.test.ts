import { assert, test } from "ubqtest";

import { assignColors, chartUsage, sortGroups } from "./usageView.ts";

import type { UsageGroup } from "@fleetfrog/protocol/domain/usage";

import type { UsagePeriod } from "./usageView.ts";

function group(id: string | null, output: number, reasoning: number | null = null): UsageGroup {
  return { id, sessions: 1, input: 0, cacheRead: 0, cacheWrite: 0, output, reasoning };
}

function period(
  groups: ReadonlyArray<UsageGroup>,
  changes: Partial<Pick<UsagePeriod, "from" | "to" | "by" | "series">> = {},
): UsagePeriod {
  return {
    from: "2026-03-30",
    to: "2026-04-01",
    by: "project",
    total: { sessions: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: null },
    agents: [],
    groups,
    series: [],
    uncounted: 0,
    ...changes,
  };
}

const eight = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id, index) => group(id, 80 - index));

test("a project keeps its colour while filters change what's shown and in what order", () => {
  const all = assignColors([], period(eight));
  const filtered = assignColors(all, period([group("d", 9), group("b", 5)]));
  assert.equal(filtered.indexOf("b"), all.indexOf("b"));
  assert.equal(filtered.indexOf("d"), all.indexOf("d"));

  const joined = assignColors(all, period([group("h", 90), ...eight.slice(0, 5)]));

  for (const id of ["a", "b", "c", "d", "e"]) {
    assert.equal(joined.indexOf(id), all.indexOf(id));
  }

  assert.equal(joined.indexOf("h"), all.indexOf("f"));
});

test("the smallest projects share one neutral series and none of their tokens are lost", () => {
  const usage = period(eight, {
    series: eight.map(({ id, output }) => ({ start: "2026-03-31", id, tokens: output })),
  });

  const { series, slots } = chartUsage(usage, assignColors([], usage));

  assert.deepEqual(
    series.map(({ ids }) => ids),
    [["a"], ["b"], ["c"], ["d"], ["e"], ["f"], ["g", "h"]],
  );
  assert.equal(series.at(-1)?.color, null);
  assert.deepEqual(slots, [
    { start: "2026-03-30", total: 0, values: [0, 0, 0, 0, 0, 0, 0] },
    { start: "2026-03-31", total: 612, values: [80, 79, 78, 77, 76, 75, 147] },
    { start: "2026-04-01", total: 0, values: [0, 0, 0, 0, 0, 0, 0] },
  ]);
});

test("a single day is charted by the hour", () => {
  const usage = period([group(null, 7)], {
    to: "2026-03-30",
    series: [{ start: "2026-03-30T23:00", id: null, tokens: 7 }],
  });

  const { slots } = chartUsage(usage, assignColors([], usage));

  assert.equal(slots.length, 24);
  assert.equal(slots[0]?.start, "2026-03-30T00:00");
  assert.deepEqual(slots.at(-1), { start: "2026-03-30T23:00", total: 7, values: [7] });
});

test("reasoning that was never reported sorts below a reported zero", () => {
  const sorted = sortGroups([group("silent", 3), group("some", 1, 4), group("zero", 2, 0)], {
    sort: "reasoning",
    ascending: false,
    name: String,
  });

  assert.deepEqual(
    sorted.map(({ id }) => id),
    ["some", "zero", "silent"],
  );
});
