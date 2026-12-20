import { assert, test } from "ubqtest";

import { reconcileUsage } from "./events.ts";

import type { Usage } from "@fleetfrog/protocol/domain/history";

function usageTotals(observations: readonly Usage[]) {
  return reconcileUsage(observations).usage;
}

const first = { input: 40, output: 20, cached: 10, reasoning: 5 };
const second = { input: 12, output: 3, cached: 0, reasoning: 1 };
const total = { input: 52, output: 23, cached: 10, reasoning: 6 };

const observation: Usage = {
  kind: "usage",
  turn: null,
  model: null,
  at: null,
  request: null,
  last: first,
  total: first,
};

test("a repeated counter and its last charge describe one response", () => {
  const usage = usageTotals([observation, observation, { ...observation, last: second, total }]);
  assert.deepEqual(usage, { ...total, unresolved: 0 });
});

test("duplicate requests count once and disputed charges stay visible", () => {
  const direct = { ...observation, request: "first", total: null };

  const usage = usageTotals([
    direct,
    direct,
    { ...direct, last: second },
    { ...direct, request: null },
    { ...direct, request: "second", last: second },
  ]);

  assert.deepEqual(usage, { ...total, unresolved: 2 });
});

test("a decreased cumulative count cannot erase earlier usage", () => {
  const usage = usageTotals([{ ...observation, total }, observation]);
  assert.deepEqual(usage, { ...total, unresolved: 1 });
});

test("an inconsistent cumulative observation cannot erase request or cached usage", () => {
  const direct = { ...observation, request: "first", total: null };
  assert.deepEqual(
    usageTotals([direct, { ...observation, request: "second", last: second, total: second }]),
    { ...first, unresolved: 1 },
  );
  assert.deepEqual(usageTotals([observation, { ...observation, total: { ...first, cached: 0 } }]), {
    ...first,
    unresolved: 1,
  });
});

test("a cumulative observation can also identify a repeated request", () => {
  const both = { ...observation, request: "first" };
  assert.deepEqual(usageTotals([both, { ...both, total: null }]), { ...first, unresolved: 0 });
  assert.deepEqual(
    usageTotals([
      { ...both, total: null },
      { ...observation, request: "second", last: second, total },
    ]),
    { ...total, unresolved: 0 },
  );
  const sameCounts = { ...both, request: "unknown", total: null };
  assert.deepEqual(usageTotals([both, sameCounts]), {
    input: 80,
    output: 40,
    cached: 20,
    reasoning: 10,
    unresolved: 0,
  });
  assert.deepEqual(usageTotals([observation, sameCounts]), {
    ...first,
    unresolved: 1,
  });
});

test("a named request after a fully explained counter is counted once", () => {
  const a = { ...observation, request: "a" };
  const b = { ...observation, request: "b", last: second, total: null };
  assert.deepEqual(usageTotals([a, b, b]), { ...total, unresolved: 0 });
  assert.deepEqual(usageTotals([a, b, { ...b, total }]), { ...total, unresolved: 0 });
  const unexplained = { ...first, output: 21 };
  assert.deepEqual(usageTotals([{ ...a, total: unexplained }, b]), {
    ...unexplained,
    unresolved: 1,
  });
  assert.deepEqual(usageTotals([a, { ...b, total: { ...total, input: 45 } }]), {
    ...first,
    unresolved: 1,
  });
});

test("a later counter settles possible overlap but leaves disputed charges unresolved", () => {
  const b = { ...observation, request: "b", last: second, total: null };
  const disputed = { ...b, last: first };
  const confirmed = { ...observation, last: null, total };
  assert.deepEqual(usageTotals([observation, b, observation]), { ...first, unresolved: 1 });
  assert.deepEqual(usageTotals([observation, b, b, disputed, confirmed]), {
    ...total,
    unresolved: 1,
  });
});

test("an unchanged counter can confirm a pending request by ID", () => {
  const a = { ...observation, request: "a" };
  const direct = { ...a, total: null };
  const b = { ...observation, request: "b", last: second, total: null };
  assert.deepEqual(usageTotals([observation, direct, observation]), { ...first, unresolved: 1 });
  assert.deepEqual(usageTotals([observation, direct, a, b]), { ...total, unresolved: 0 });
  const anonymous = { ...observation, total };
  assert.deepEqual(usageTotals([anonymous, direct, b, { ...a, total }]), {
    ...total,
    unresolved: 1,
  });
  assert.deepEqual(usageTotals([observation, direct, { ...a, last: null }]), {
    ...first,
    unresolved: 1,
  });
  assert.deepEqual(usageTotals([a, { ...a, last: null }, direct]), { ...first, unresolved: 0 });
});

test("a complete counter supplies the missing breakdown of an identified charge", () => {
  const a = { ...observation, request: "a", last: { ...first, cached: null, reasoning: null } };
  const b = { ...observation, request: "b", last: { ...second, cached: 2 }, total: null };
  assert.deepEqual(usageTotals([a, b, b]), { ...total, cached: 12, unresolved: 0 });
  assert.deepEqual(usageTotals([a, { ...b, total: { ...total, reasoning: 5 } }]), {
    ...first,
    unresolved: 1,
  });
});

test("a counter cannot replace known request details with higher charges", () => {
  const a = { ...observation, request: "a" };
  const b = { ...observation, request: "b", last: { ...second, cached: 2 } };

  for (const counter of [
    { ...total, cached: 30, reasoning: 15 },
    { ...total, cached: 13 },
    { ...total, cached: 12, reasoning: 7 },
  ]) {
    assert.deepEqual(usageTotals([a, { ...b, total: counter }]), { ...first, unresolved: 1 });
  }

  for (const last of [
    { ...second, cached: 13 },
    { ...second, reasoning: 4 },
  ]) {
    assert.deepEqual(usageTotals([a, { ...b, last, total: null }]), { ...first, unresolved: 1 });
  }
});

test("unknown details stay unknown until the counter supplies them", () => {
  const last = { ...first, cached: null, reasoning: null };
  const a = { ...observation, request: "a", last, total: null };
  const b = { ...observation, request: "b", last: second, total: null };
  const incomplete = { ...total, cached: null, reasoning: null };
  assert.deepEqual(usageTotals([a, b]), { ...incomplete, unresolved: 0 });
  const confirmed = { ...total, cached: 0, reasoning: 1 };
  assert.deepEqual(usageTotals([a, b, { ...b, total: confirmed }]), {
    ...confirmed,
    unresolved: 0,
  });
  const all = { ...first, cached: first.input, reasoning: first.output };
  assert.deepEqual(usageTotals([a, { ...a, total: all }]), { ...all, unresolved: 0 });
});

test("an oversized sum leaves a readable total with an unresolved charge", () => {
  const direct = { ...observation, request: "first", total: null };
  const largest = { ...first, input: Number.MAX_SAFE_INTEGER };
  assert.deepEqual(
    usageTotals([
      { ...direct, last: largest },
      { ...direct, request: "second" },
    ]),
    { ...largest, unresolved: 1 },
  );
});

test("missing usage details cannot mask a drop below known cached or reasoning tokens", () => {
  const direct = { ...observation, request: "first", total: null };
  const missing = { ...second, cached: null, reasoning: null };

  const partial = {
    ...observation,
    request: "second",
    last: missing,
    total: { ...total, cached: 0, reasoning: 0 },
  };

  assert.deepEqual(usageTotals([direct, partial]), { ...first, unresolved: 1 });
  assert.deepEqual(
    usageTotals([
      observation,
      { ...observation, total: { ...first, cached: null, reasoning: null } },
      partial,
    ]),
    { ...first, cached: null, reasoning: null, unresolved: 1 },
  );
});

test("a request sets a minimum even when the cumulative breakdown is missing", () => {
  const start = { input: 20, output: 10, cached: 0, reasoning: 0 };
  const subtotal = { input: 60, output: 30, cached: null, reasoning: null };
  const middle = { ...observation, total: subtotal };

  const end = {
    ...observation,
    last: { ...second, cached: null, reasoning: null },
    total: { input: 72, output: 33, cached: 0, reasoning: 0 },
  };

  const initial = { ...observation, last: start, total: start };
  assert.deepEqual(usageTotals([initial, middle, end]), { ...subtotal, unresolved: 1 });
  assert.deepEqual(
    usageTotals([
      initial,
      middle,
      middle,
      { ...end, total: { ...end.total, cached: 10, reasoning: 5 } },
    ]),
    { ...end.total, cached: 10, reasoning: 5, unresolved: 0 },
  );
});
