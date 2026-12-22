import { assert, test } from "ubqtest";

import { modelResponses, sessionTokens } from "./modelResponses.ts";

import type { Counts, Usage } from "@fleetfrog/protocol/domain/history";

const common = {
  kind: "usage",
  at: "2026-06-03T10:00:00Z",
  model: "heron",
  turn: "turn-1",
  request: null,
  last: null,
  total: null,
} as const;

const counts = (input: number, output: number, cached = 0, reasoning = 0): Counts => ({
  input,
  output,
  cached,
  reasoning,
});

const claude = (
  message: string,
  report: Partial<NonNullable<Usage["claude"]>>,
  extra: Partial<Usage> = {},
): Usage => ({
  ...common,
  request: "request-1",
  claude: {
    message,
    uncached: null,
    cached: null,
    cacheWrite: null,
    output: null,
    reasoning: null,
    ...report,
  },
  ...extra,
});

test("a Codex response is charged once however often its running total repeats", () => {
  const first = { ...common, last: counts(100, 10, 60, 4), total: counts(100, 10, 60, 4) };

  const second = {
    ...common,
    model: "swift",
    last: counts(50, 5, 40, 1),
    total: counts(150, 15, 100, 5),
  };

  const { responses } = modelResponses([first, first, second, second]);

  assert.match(responses, [
    { model: "heron", input: 40, cacheRead: 60, output: 10, reasoning: 4 },
    { model: "swift", input: 10, cacheRead: 40, output: 5, reasoning: 1 },
  ]);
  assert.equal(responses.length, 2);
});

test("a Codex session that continues another's running total charges only its own responses", () => {
  const { responses } = modelResponses([
    { ...common, last: counts(20, 2), total: counts(1020, 102) },
    { ...common, last: counts(30, 3), total: counts(1050, 105) },
  ]);

  assert.match(responses, [
    { input: 20, output: 2 },
    { input: 30, output: 3 },
  ]);
});

test("tokens a Codex log skipped are counted without naming a model", () => {
  const { responses } = modelResponses([
    { ...common, last: counts(20, 2), total: counts(20, 2) },
    { ...common, last: counts(30, 3), total: counts(90, 9) },
  ]);

  assert.match(responses, [
    { model: "heron", input: 20, output: 2 },
    { model: null, input: 70, output: 7 },
  ]);
});

test("a Codex running total that restarts charges the latest response", () => {
  const { responses } = modelResponses([
    { ...common, last: counts(500, 50), total: counts(500, 50) },
    { ...common, turn: "turn-2", last: counts(30, 3), total: counts(30, 3) },
  ]);

  assert.match(responses, [{ input: 500 }, { model: "heron", input: 30, output: 3 }]);
});

test("a Codex report the log repeats counts once", () => {
  const { responses } = modelResponses([
    { ...common, last: counts(10, 1), total: counts(10, 1) },
    { ...common, last: counts(10, 1), total: counts(20, 2) },
    { ...common, last: counts(10, 1), total: counts(10, 1) },
    { ...common, last: counts(10, 1), total: counts(30, 3) },
  ]);

  assert.deepEqual(
    responses.map(({ input, output }) => [input, output]),
    [
      [10, 1],
      [10, 1],
      [10, 1],
    ],
  );
});

test("Claude's blocks for one response count once at their highest", () => {
  const { responses, unusable } = modelResponses([
    claude("message-1", { uncached: 10, cached: 6, cacheWrite: 2, output: 1 }),
    claude("message-1", { uncached: 10, cached: 6, cacheWrite: 2, output: 40, reasoning: 8 }),
    claude("message-1", { uncached: 3, output: 2, advisor: 0 }, { model: "swift" }),
  ]);

  assert.equal(unusable, 0);
  assert.match(responses, [
    { model: "heron", input: 10, cacheRead: 6, cacheWrite: 2, output: 40, reasoning: 8 },
    { model: "swift", input: 3, cacheRead: null, output: 2, reasoning: null },
  ]);
});

test("session totals report what they couldn't use instead of guessing", () => {
  assert.deepEqual(
    sessionTokens([claude("message-1", { uncached: 10, cached: 6, cacheWrite: 2 })]),
    {
      reported: false,
      usage: { input: 0, output: 0, cached: null, reasoning: null, unresolved: 1 },
    },
  );
});
