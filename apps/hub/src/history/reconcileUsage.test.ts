import { assert, test } from "ubqtest";

import { reconcileUsage } from "./reconcileUsage.ts";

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

test("Claude can report the final output separately from the input", () => {
  const start = {
    ...observation,
    request: "req_1",
    model: "swift",
    last: null,
    total: null,
    claude: { message: "msg_1", uncached: 8, cached: 2, cacheWrite: 3, output: 1, reasoning: null },
  };

  const delta = {
    ...start,
    model: null,
    claude: {
      message: "msg_1",
      uncached: null,
      cached: null,
      cacheWrite: null,
      output: 9,
      reasoning: 4,
    },
  };

  for (const reports of [
    [start, delta],
    [delta, start, delta],
  ]) {
    assert.deepEqual(reconcileUsage(reports), {
      reported: true,
      usage: { input: 13, output: 9, cached: 2, reasoning: 4, unresolved: 0 },
      byModel: [{ model: "swift", input: 13, output: 9 }],
    });
  }

  assert.match(reconcileUsage([delta]), { reported: false, usage: { unresolved: 1 } });
});

test("Claude counts independent blocks once and keeps the largest observed input channels", () => {
  const block = {
    ...observation,
    model: "swift",
    request: "r:1",
    claude: { message: "m", uncached: 10, cached: 6, cacheWrite: 2, output: 1, reasoning: null },
    last: null,
    total: null,
  };

  const complete = {
    ...block,
    claude: { ...block.claude, uncached: 8, cached: 8, cacheWrite: 4, output: 5, reasoning: 2 },
  };

  const other = { ...block, request: "1", claude: { ...block.claude, message: "m:r" } };

  for (const observations of [
    [block, complete, other],
    [complete, block, other, complete],
    [block, { ...complete, model: null }, other],
    [{ ...block, model: null }, complete, other],
  ]) {
    assert.deepEqual(reconcileUsage(observations), {
      reported: true,
      usage: { input: 40, output: 6, cached: 14, reasoning: null, unresolved: 0 },
      byModel: [{ model: "swift", input: 40, output: 6 }],
    });
  }
});

const response = {
  ...observation,
  request: "req_1",
  claude: { message: "msg_1", uncached: 28, cached: 10, cacheWrite: 2, output: 20, reasoning: 5 },
  last: null,
  total: null,
};

test("ambiguous Claude identity, impossible counts and conflicting model names cannot add a second charge", () => {
  const identified = { ...response, model: "swift" };

  const noMessage = { ...response.claude, message: null };
  const unknown = { ...identified, request: null, claude: noMessage };
  assert.deepEqual(reconcileUsage([unknown]), {
    reported: false,
    usage: { input: 0, output: 0, cached: 0, reasoning: 0, unresolved: 1 },
    byModel: [],
  });

  const charges = [
    { ...identified, request: null },
    { ...identified, claude: noMessage },
    { ...identified, request: null },
    identified,
    { ...identified, model: "other" },
    { ...identified, model: null },
    identified,
    {
      ...identified,
      request: "req_2",
      claude: { ...response.claude, message: "msg_2", cacheWrite: Number.MAX_SAFE_INTEGER },
    },
    { ...identified, claude: { ...response.claude, reasoning: 21 } },
  ];

  assert.deepEqual(reconcileUsage(charges), {
    reported: true,
    usage: { ...first, unresolved: 5 },
    byModel: [{ model: null, input: 40, output: 20 }],
  });
});

test("a Claude repeat whose inputs overflow cannot erase a usable response", () => {
  const valid = { ...response, model: "swift" };

  const overflow = {
    ...response,
    model: "other",
    claude: { ...response.claude, cacheWrite: Number.MAX_SAFE_INTEGER },
  };

  for (const reports of [
    [valid, overflow],
    [overflow, valid],
  ]) {
    assert.deepEqual(reconcileUsage(reports), {
      reported: true,
      usage: { ...first, unresolved: 1 },
      byModel: [{ model: "swift", input: 40, output: 20 }],
    });
  }
});

test("Claude deltas that cannot form one consistent total stay unresolved", () => {
  const empty = {
    message: "msg_1",
    uncached: null,
    cached: null,
    cacheWrite: null,
    output: null,
    reasoning: null,
  };

  const start = { ...response, claude: { ...empty, uncached: 8, output: 4 } };

  for (const delta of [
    { ...empty, reasoning: 5 },
    { ...empty, cached: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.match(reconcileUsage([start, { ...response, claude: delta }]), {
      reported: false,
      usage: { unresolved: 2 },
    });
  }

  assert.deepEqual(usageTotals([start, { ...response, claude: empty }]), {
    input: 8,
    output: 4,
    cached: null,
    reasoning: null,
    unresolved: 1,
  });
});

test("an incomplete Claude block cannot hide a usable response or turn missing counters into zero", () => {
  const partial = {
    ...response,
    claude: {
      message: null,
      uncached: 13,
      cacheWrite: 0,
      output: 2,
      cached: null,
      reasoning: null,
    },
  };

  const invalid = { ...partial, claude: { ...partial.claude, message: "msg_1", output: null } };
  assert.deepEqual(usageTotals([partial, invalid, partial]), {
    input: 13,
    output: 2,
    cached: null,
    reasoning: null,
    unresolved: 1,
  });
});

test("an advisor with a missing request ID still has a separate charge from the main response", () => {
  const advisor = {
    ...response,
    request: null,
    claude: {
      message: "msg_1",
      advisor: 0,
      uncached: 12,
      cacheWrite: null,
      cached: 0,
      output: 3,
      reasoning: 1,
    },
  };

  assert.deepEqual(usageTotals([response, advisor, advisor]), { ...total, unresolved: 0 });
});

test("a single Claude report can consist entirely of cache and reasoning tokens", () => {
  const only = {
    ...response,
    claude: { ...response.claude, uncached: 0, cacheWrite: 4, output: 5 },
  };

  const earlier = { ...only, claude: { ...only.claude, output: 1, reasoning: null } };
  const expected = { input: 14, cached: 10, output: 5, reasoning: 5, unresolved: 0 };
  assert.deepEqual(usageTotals([only]), expected);
  assert.deepEqual(usageTotals([only, earlier]), expected);

  const cached = {
    ...only,
    claude: { ...only.claude, cacheWrite: null },
  };

  assert.deepEqual(usageTotals([cached]), { ...expected, input: 10 });
  const partial = { ...cached, claude: { ...cached.claude, cached: 3, reasoning: 1 } };
  assert.deepEqual(usageTotals([cached, partial]), { ...expected, input: 10 });
});

test("a Claude response with just one stable ID can still be counted", () => {
  const message = { ...response, request: null };
  const request = { ...response, claude: { ...response.claude, message: null } };

  for (const event of [message, request]) {
    assert.deepEqual(usageTotals([event]), { ...first, unresolved: 0 });
    assert.deepEqual(usageTotals([event, event]), { ...first, unresolved: 0 });
  }
});

test("only a response that explains the increase earns a model's tokens", () => {
  const a = { ...observation, model: "swift" };
  const b = { ...observation, model: "heron", last: second, total };
  const repeated = { ...a, model: "heron", turn: "other" };

  const result = reconcileUsage([a, repeated, b, b]);

  assert.deepEqual(result.usage, { ...total, unresolved: 0 });
  assert.equal(result.byModel.length, 2);
  assert.deepEqual(
    result.byModel.find((row) => row.model === "swift"),
    {
      model: "swift",
      input: 40,
      output: 20,
    },
  );
  assert.deepEqual(
    result.byModel.find((row) => row.model === "heron"),
    {
      model: "heron",
      input: 12,
      output: 3,
    },
  );
});

test("a first request ID does not reassign earlier anonymous usage", () => {
  const a = { ...observation, model: "swift" };
  const identified = { ...a, model: "heron", request: "charge", last: second, total };
  const later = { ...identified, model: "other", total: null };

  const initial = reconcileUsage([a, identified]);

  assert.equal(initial.byModel.length, 2);
  assert.deepEqual(
    initial.byModel.find((row) => row.model === "heron"),
    {
      model: "heron",
      input: 12,
      output: 3,
    },
  );
  const result = reconcileUsage([a, identified, later]);

  assert.deepEqual(result.usage, { ...total, unresolved: 0 });
  assert.deepEqual(result.byModel, [
    { model: "swift", input: 40, output: 20 },
    { model: null, input: 12, output: 3 },
  ]);
});

test("a cumulative jump, a disputed request and missing evidence stay unattributed", () => {
  const last = { ...observation, model: "swift", last: second, total };
  const direct = { ...last, request: "bill", total: null };
  const conflict = { ...direct, last: first };
  const pending = { ...direct, request: "later" };

  for (const observations of [
    [last],
    [{ ...last, last: null }],
    [observation, { ...last, total: { ...total, cached: 12 } }],
    [observation, pending, last],
    [direct, conflict, { ...observation, total }],
  ]) {
    assert.deepEqual(reconcileUsage(observations).byModel, [
      { model: null, input: 52, output: 23 },
    ]);
  }
});

test("unattributed tokens can belong entirely to input or output", () => {
  for (const counts of [
    { input: 4, output: 0 },
    { input: 0, output: 3 },
  ]) {
    const result = reconcileUsage([
      { ...observation, last: null, total: { ...counts, cached: 0, reasoning: 0 } },
    ]);

    assert.deepEqual(result.byModel, [{ model: null, ...counts }]);
  }
});

test("conflicting request evidence invalidates a model even without a new charge", () => {
  const initial = { ...observation, request: "one", model: "swift" };
  const differentModel = { ...initial, last: null, model: "heron" };
  const differentCharge = { ...initial, last: second, total: { ...second, input: 1 } };
  const repeated = { ...initial, last: null };

  for (const other of [differentModel, differentCharge]) {
    for (const records of [
      [initial, other],
      [other, initial],
    ]) {
      assert.deepEqual(reconcileUsage(records).byModel, [{ model: null, input: 40, output: 20 }]);
    }
  }

  assert.deepEqual(reconcileUsage([initial, repeated]).byModel, [
    { model: "swift", input: 40, output: 20 },
  ]);
});

test("an unresolved anonymous charge can overlap the next counter increase", () => {
  const unknown = { ...observation, model: "swift", total: null };
  const possibleRepeat = { ...observation, model: "heron" };
  const later = { ...observation, model: "heron", last: second, total };
  const direct = { ...possibleRepeat, request: "one", total: null };
  const empty = { ...unknown, last: { input: 0, output: 0, cached: 0, reasoning: 0 } };

  assert.deepEqual(reconcileUsage([empty, possibleRepeat]).byModel, [
    { model: "heron", input: 40, output: 20 },
  ]);

  for (const next of [possibleRepeat, direct]) {
    const result = reconcileUsage([unknown, next, later]);

    assert.deepEqual(result.usage, { ...total, unresolved: 1 });
    assert.deepEqual(result.byModel, [
      { model: "heron", input: 12, output: 3 },
      { model: null, input: 40, output: 20 },
    ]);
  }
});

test("a possible replay cannot contradict an earlier model's cache breakdown", () => {
  const cached = { input: 10, output: 10, cached: 10, reasoning: 0 };
  const partial = { input: 20, output: 20, cached: null, reasoning: 0 };
  const charge = { ...second, cached: 10 };
  const start = { ...observation, last: null, total: cached };
  const earlier = { ...observation, model: "heron", last: cached, total: partial };

  const next = {
    ...observation,
    model: "robin",
    last: charge,
    total: { input: 32, output: 23, cached: 20, reasoning: 1 },
  };

  for (const pending of [
    { ...next, total: null },
    { ...next, last: null, total: partial, request: "one" },
  ]) {
    const result = reconcileUsage([start, earlier, pending, { ...next, request: pending.request }]);
    assert.deepEqual(result.byModel, [
      { model: "heron", input: 10, output: 10 },
      { model: null, input: 22, output: 13 },
    ]);
  }
});

test("a later cache or reasoning count can dispute models after a partial total", () => {
  for (const field of ["cached", "reasoning"] as const) {
    const counts = (n: number, part: number | null) => ({
      input: n,
      output: n,
      cached: 0,
      reasoning: 0,
      [field]: part,
    });

    const start = { ...observation, model: "swift", last: counts(10, 10), total: counts(10, 10) };
    const middle = { ...start, total: counts(20, null) };
    const end = { ...start, last: counts(10, 0), total: counts(30, 10) };
    const result = reconcileUsage([start, middle, end]);

    assert.deepEqual(result.usage, { ...end.total, unresolved: 0 });
    assert.deepEqual(result.byModel, [
      { model: "swift", input: 10, output: 10 },
      { model: null, input: 20, output: 20 },
    ]);
    assert.deepEqual(reconcileUsage([start, middle, { ...end, total: counts(30, 20) }]).byModel, [
      { model: "swift", input: 30, output: 30 },
    ]);
  }
});

test("a request first seen with only a counter cannot claim a later increase", () => {
  const base = { input: 28, output: 17, cached: 10, reasoning: 4 };
  const known = { ...observation, model: "swift", last: base, total: base };
  const partial = { ...observation, model: "heron", request: "one", last: null };
  const next = { ...partial, total, last: second };

  assert.deepEqual(reconcileUsage([known, partial, next]).byModel, [
    { model: "swift", input: 28, output: 17 },
    { model: null, input: 24, output: 6 },
  ]);
});

test("unrelated increases do not settle an anonymous charge", () => {
  const pending = { ...observation, model: "swift", total: null };
  const other = { ...observation, model: "heron", request: "other", last: second };
  const repeat = { ...observation, model: "kestrel", total };

  for (const counter of [null, second]) {
    const result = reconcileUsage([pending, { ...other, total: counter }, repeat]);
    assert.deepEqual(result.usage, { ...total, unresolved: 1 });
    assert.deepEqual(result.byModel, [
      { model: "heron", input: 12, output: 3 },
      { model: null, input: 40, output: 20 },
    ]);
  }
});

test("named requests merge by model and a retry cannot create another charge", () => {
  const a = { ...observation, model: "swift", request: "one", total: null };
  const b = { ...a, request: "two", last: second };
  const result = reconcileUsage([a, b, b, { ...b, total }]);
  assert.deepEqual(result.byModel, [{ model: "swift", input: 52, output: 23 }]);
  assert.deepEqual(reconcileUsage([{ ...a, request: null }]).byModel, []);
  assert.deepEqual(
    reconcileUsage([{ ...a, last: { input: 0, output: 0, cached: null, reasoning: null } }])
      .byModel,
    [],
  );
});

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
