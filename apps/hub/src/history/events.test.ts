import { assert, test } from "ubqtest";

import { usageTotals } from "./events.ts";

import type { Usage } from "@fleetfrog/protocol/domain/history";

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
  assert.deepEqual(usageTotals([both, { ...both, request: "unknown", total: null }]), {
    ...first,
    unresolved: 1,
  });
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
