import { assert, test } from "ubqtest";

import {
  assignColors,
  axisTop,
  chartedColors,
  chartUsage,
  labelledSlots,
  sortGroups,
  roundedCosts,
} from "./usageView.ts";

import type { UsageGroup } from "@fleetfrog/protocol/domain/usage";

import type { UsagePeriod } from "./usageView.ts";

const nothing = {
  sessions: 1,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: null,
  cost: null,
  cacheSaving: null,
  cacheHitRate: null,
  unpriced: 0,
};

function group(
  id: string | null,
  output: number,
  changes: Partial<Pick<UsageGroup, "reasoning" | "cost" | "cacheSaving" | "unpriced">> = {},
): UsageGroup {
  return { ...nothing, id, output, ...changes };
}

function period(
  groups: ReadonlyArray<UsageGroup>,
  changes: Partial<Pick<UsagePeriod, "from" | "to" | "by" | "series" | "agents">> = {},
): UsagePeriod {
  return {
    from: "2026-03-30",
    to: "2026-04-01",
    scope: { range: "week" },
    by: "project",
    total: nothing,
    agents: [],
    groups,
    series: [],
    topSessions: { cost: [], tokens: [] },
    uncounted: 0,
    claudeUsageMayBeIncompleteBefore: null,
    ...changes,
  };
}

const eight = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id, index) => group(id, 80 - index));

test("a project keeps its colour while filters change what's shown and in what order", () => {
  const all = assignColors({}, period(eight), "tokens");
  const filtered = assignColors(all, period([group("d", 9), group("b", 5)]), "tokens");
  assert.equal(filtered.b, all.b);
  assert.equal(filtered.d, all.d);

  const joined = assignColors(all, period([group("h", 90), ...eight.slice(0, 5)]), "tokens");

  for (const id of ["a", "b", "c", "d", "e"]) {
    assert.equal(joined[id], all[id]);
  }

  assert.equal(joined.h, all.f);
});

test("a provider has the same colour whichever others are shown and whoever used the most", () => {
  const colors = {
    codex: "openai-1",
    "claude-code": "anthropic-1",
    deepseek: "deepseek-1",
    "grok-build": "xai-1",
    pi: "pi-1",
    opencode: "opencode-1",
    "kimi-code": "kimi-1",
    antigravity: "google-1",
    zcode: "zai-1",
  } as const;

  const providers = Object.entries(colors);

  for (const start of providers.keys()) {
    const shown = [...providers, ...providers].slice(start, start + 7);
    const mostFirst = shown.map(([agent], index) => group(agent, 80 - index));
    const leastFirst = shown.map(([agent], index) => group(agent, 10 + index));

    for (const groups of [mostFirst, leastFirst]) {
      const assigned = assignColors({}, period(groups, { by: "agent" }), "tokens");
      assert.deepEqual(assigned, Object.fromEntries(shown));
    }
  }

  assert.deepEqual(assignColors({}, period([group("claude-code", 1)], { by: "agent" }), "tokens"), {
    "claude-code": "anthropic-1",
  });
});

test("days keep a provider's colour when nothing else was used, and one colour of their own otherwise", () => {
  const colorOf = (agents: ReadonlyArray<string>) =>
    chartUsage(
      period([group("2026-03-31", 9)], { by: "day", agents: agents.map((id) => group(id, 9)) }),
      { colors: {}, measure: "tokens" },
    ).series[0]?.color;

  assert.equal(colorOf(["claude-code"]), "anthropic-1");
  assert.equal(colorOf(["claude-code", "codex"]), "chart-1");
});

test("models take shades of their provider's colour, wherever they ran", () => {
  const usage = period(
    [
      group("anthropic/claude-opus-5-6", 90),
      group("gpt-6.3-astra", 80),
      group("claude-sonnet-5-6", 70),
      group("glm-6", 60),
      group("claude-haiku-5-5", 50),
      group("claude-fable-5-2", 40),
      group("accounts/fireworks/models/deepseek-v4p1", 30),
    ],
    { by: "model" },
  );

  const colors = assignColors({}, usage, "tokens");

  assert.deepEqual(colors, {
    "anthropic/claude-opus-5-6": "anthropic-1",
    "claude-sonnet-5-6": "anthropic-2",
    "claude-haiku-5-5": "anthropic-3",
    "gpt-6.3-astra": "openai-1",
    "glm-6": "zai-1",
    "accounts/fireworks/models/deepseek-v4p1": "deepseek-1",
  });

  assert.deepEqual(
    chartUsage(usage, { colors, measure: "tokens" }).series.map(({ ids }) => ids),
    [
      ["anthropic/claude-opus-5-6"],
      ["claude-sonnet-5-6"],
      ["claude-haiku-5-5"],
      ["gpt-6.3-astra"],
      ["accounts/fireworks/models/deepseek-v4p1"],
      ["glm-6"],
      ["claude-fable-5-2"],
    ],
  );
});

test("a model left over alone keeps its provider's colour, and two or more share the neutral one", () => {
  const models = [
    group("claude-opus-5-6", 90),
    group("claude-sonnet-5-6", 80),
    group("claude-haiku-5-5", 70),
    group("gpt-6.3-astra", 60),
    group("gpt-6.2-sol", 50),
    group("deepseek-v4p1", 40),
    group("grok-4.7", 30),
  ];

  const colorsOf = (groups: typeof models) =>
    assignColors({}, period(groups, { by: "model" }), "tokens");

  const held = colorsOf(models);
  const wider = period([...models, group("grok-4.6", 20)], { by: "model" });

  assert.equal(held["grok-4.7"], "xai-1");
  assert.deepEqual(
    chartUsage(wider, {
      colors: chartedColors(held, wider, "tokens"),
      measure: "tokens",
    }).series.at(-1)?.ids,
    ["grok-4.7", "grok-4.6"],
  );
  assert.equal(colorsOf([...models, group("grok-4.6", 20)])["grok-4.7"], undefined);
});

test("the smallest projects share one neutral series and none of their tokens are lost", () => {
  const usage = period(eight, {
    series: eight.map(({ id, output }) => ({
      start: "2026-03-31",
      id,
      tokens: output,
      cost: null,
      unpriced: 0,
    })),
  });

  const { series, slots } = chartUsage(usage, {
    colors: assignColors({}, usage, "tokens"),
    measure: "tokens",
  });

  assert.deepEqual(
    series.map(({ ids }) => ids),
    [["a"], ["b"], ["c"], ["d"], ["e"], ["f"], ["g", "h"]],
  );
  assert.equal(series.at(-1)?.color, null);
  assert.deepEqual(
    slots.map(({ start, total, values }) => [start, total.value, values.map(({ value }) => value)]),
    [
      ["2026-03-30", 0, [0, 0, 0, 0, 0, 0, 0]],
      ["2026-03-31", 612, [80, 79, 78, 77, 76, 75, 147]],
      ["2026-04-01", 0, [0, 0, 0, 0, 0, 0, 0]],
    ],
  );
});

test("a single day is charted by the hour", () => {
  const usage = period([group(null, 7)], {
    to: "2026-03-30",
    series: [{ start: "2026-03-30T23:00", id: null, tokens: 7, cost: null, unpriced: 7 }],
  });

  const { slots } = chartUsage(usage, {
    colors: assignColors({}, usage, "tokens"),
    measure: "tokens",
  });

  assert.equal(slots.length, 24);
  assert.equal(slots[0]?.start, "2026-03-30T00:00");
  assert.match(slots.at(-1), { start: "2026-03-30T23:00", total: { value: 7 } });
});

test("a range too long for a bar a day is charted by the month", () => {
  const usage = period([group(null, 9)], {
    from: "2025-11-20",
    to: "2026-04-01",
    series: [
      { start: "2025-11-20", id: null, tokens: 1, cost: null, unpriced: 1 },
      { start: "2026-03-01", id: null, tokens: 3, cost: null, unpriced: 3 },
      { start: "2026-03-31", id: null, tokens: 5, cost: null, unpriced: 5 },
    ],
  });

  const { slots } = chartUsage(usage, {
    colors: assignColors({}, usage, "tokens"),
    measure: "tokens",
  });

  assert.deepEqual(
    slots.map(({ start, total }) => [start, total.value]),
    [
      ["2025-11", 1],
      ["2025-12", 0],
      ["2026-01", 0],
      ["2026-02", 0],
      ["2026-03", 8],
      ["2026-04", 0],
    ],
  );
});

test("reasoning that was never reported sorts below a reported zero", () => {
  const sorted = sortGroups(
    [group("silent", 3), group("some", 1, { reasoning: 4 }), group("zero", 2, { reasoning: 0 })],
    {
      sort: "reasoning",
      ascending: false,
      name: String,
    },
  );

  assert.deepEqual(
    sorted.map(({ id }) => id),
    ["some", "zero", "silent"],
  );
});

test("groups without a price sort below ones where caching cost more than it saved", () => {
  const sorted = sortGroups(
    [
      group("saved", 1, { cacheSaving: 3 }),
      group("unpriced", 1, { cacheSaving: null }),
      group("lost", 1, { cacheSaving: -2 }),
    ],
    { sort: "cacheSaving", ascending: false, name: String },
  );

  assert.deepEqual(
    sorted.map(({ id }) => id),
    ["saved", "lost", "unpriced"],
  );
});

test("a cost chart keeps tokens without a price apart from tokens that cost nothing", () => {
  const usage = period([group("a", 10, { cost: 3 }), group("b", 20, { unpriced: 20 })], {
    series: [
      { start: "2026-03-30", id: "a", tokens: 10, cost: 3, unpriced: 0 },
      { start: "2026-03-30", id: "b", tokens: 20, cost: null, unpriced: 20 },
    ],
  });

  const { slots } = chartUsage(usage, {
    colors: assignColors({}, usage, "cost"),
    measure: "cost",
  });

  assert.deepEqual(slots[0]?.total, { value: 3, unpriced: 20 });
  assert.deepEqual(slots[0]?.values, [
    { value: 3, unpriced: 0 },
    { value: 0, unpriced: 20 },
  ]);
  assert.deepEqual(slots[1]?.total, { value: 0, unpriced: 0 });
});

test("small costs have whole cents at the top and middle of the chart", () => {
  assert.equal(axisTop(0.38), 0.4);
  assert.equal(axisTop(0.027) / 2, 0.02);
  assert.equal(axisTop(0.003) / 2, 0.01);
});

test("a chart labels every bar that has room, and evenly spaced ones when they don't all fit", () => {
  assert.deepEqual(labelledSlots(7, 7), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(
    labelledSlots(30, 29.5),
    [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28],
  );
  assert.deepEqual(labelledSlots(7, 3.4), [0, 3, 6]);
  assert.deepEqual(labelledSlots(30, 0.5), [14]);
});

test("displayed costs share the total's cents without rounding up an incomplete total", () => {
  const amounts = [40.412, 37.343, 11.904, 10.431].map((value) => ({ value, unpriced: 0 }));

  const figures = (unpriced: number) =>
    roundedCosts(amounts, { value: 100.09, unpriced }).map((part) => part.rounded);

  assert.deepEqual(figures(0), [40.41, 37.34, 11.91, 10.43]);

  const parts = [
    { value: 1.005, unpriced: 0 },
    { value: 0.004, unpriced: 2 },
  ];

  assert.deepEqual(
    roundedCosts(parts, { value: 1.009, unpriced: 2 }).map((part) => part.rounded),
    [1, 0],
  );
  assert.deepEqual(
    roundedCosts([{ value: 1.005, unpriced: 0 }], { value: 1.005, unpriced: 0 }).map(
      (part) => part.rounded,
    ),
    [1.01],
  );
});

test("a breakdown below one cent never assigns a full cent to a row", () => {
  const input = { value: 0.006, unpriced: 0 };
  assert.equal(roundedCosts([input], input)[0]?.rounded, 0);
});

test("only fully priced rows can take a spare cent", () => {
  const partial = { value: 3.556, unpriced: 9 };

  for (const unpriced of [0, 1]) {
    const rows = [partial, { value: 1.004, unpriced }];
    const costs = roundedCosts(rows, { value: 4.56, unpriced: 9 + unpriced });

    assert.deepEqual(
      costs.map((part) => part.rounded),
      unpriced ? [3.55, 1] : [3.55, 1.01],
    );
  }
});
