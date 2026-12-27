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

  assert.deepEqual(unusable, []);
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
      unresolved: 1,
    },
  );
});

test("each response keeps what its price depends on", () => {
  const { responses } = modelResponses([
    claude("short", {
      uncached: 10,
      cached: 80_000,
      cacheWrite: 20,
      cacheWriteHour: 15,
      output: 1,
    }),
    claude("over 100,000", { uncached: 1, cached: 100_000, output: 1 }, { speed: "fast" }),
    claude("exactly 272,000", { uncached: 0, cached: 272_000, output: 1 }),
    claude("over 272,000", { uncached: 1, cached: 272_000, output: 1 }),
  ]);

  assert.match(responses, [
    { promptOver: 0, speed: null, cacheWrite: 20, cacheWriteHour: 15 },
    { promptOver: 100_000, speed: "fast", cacheWriteHour: 0 },
    { promptOver: 200_000 },
    { promptOver: 272_000 },
  ]);
});

test("Codex cache writes are part of its input, so they come out of uncached input", () => {
  const written = { ...counts(300_000, 10, 200_000), cacheWrite: 60_000 };

  assert.match(modelResponses([{ ...common, last: written, total: written }]).responses, [
    { input: 40_000, cacheRead: 200_000, cacheWrite: 60_000, promptOver: 272_000 },
  ]);
});

test("a Claude Code message that used no tokens isn't a response", () => {
  const { responses } = modelResponses([
    claude("notice", { uncached: 0, cached: 0, cacheWrite: 0, output: 0 }, { model: null }),
  ]);

  assert.deepEqual(responses, []);
});

test("a message reported tens of thousands of times is still one response", () => {
  const reports = Array.from({ length: 40_000 }, (_, index) =>
    claude("message-1", { uncached: 10, output: index }),
  );

  const { responses } = modelResponses(reports);

  assert.match(responses, [{ input: 10, output: 39_999 }]);
  assert.equal(responses[0]?.reports.length, 40_000);
});

test("an identified Codex response without a running total keeps its model and counts once", () => {
  const missing = { ...common, responseId: "resp-1", last: counts(40, 5, 15, 2) };
  const { responses, unusable } = modelResponses([missing, { ...missing, turn: "another" }]);
  assert.deepEqual(unusable, []);
  assert.match(responses, [{ model: "heron", input: 25, cacheRead: 15, output: 5, reasoning: 2 }]);
  assert.deepEqual(modelResponses([{ ...common, last: missing.last }]).unusable, [0]);
});

test("a named Codex report fills a missing model without adding to the next running total", () => {
  const last = counts(40, 5, 15, 2);
  const report = { ...common, responseId: "resp-1", last };
  const { responses, unusable } = modelResponses([report, { ...report, model: null, total: last }]);
  assert.deepEqual(unusable, []);
  assert.match(responses, [{ model: "heron", input: 25, cacheRead: 15, output: 5 }]);
});

test("a gap with several Codex models keeps the running total and leaves unexplained tokens unpriced", () => {
  const first = { ...common, last: counts(10, 1), total: counts(10, 1) };
  const missing = { ...common, responseId: "resp-2", last: counts(20, 2) };

  const next = {
    ...common,
    model: "swift",
    responseId: "resp-3",
    last: counts(30, 3),
    total: counts(90, 9),
  };

  assert.match(modelResponses([first, missing, next]).responses, [
    { input: 10 },
    { input: 80, model: null },
  ]);
});

test("an identified Codex report survives the first running total and a counter reset", () => {
  const missing = { ...common, responseId: "resp-b", last: counts(20, 2) };
  const next = { ...common, responseId: "resp-c", last: counts(30, 3), total: counts(30, 3) };
  assert.match(sessionTokens([missing, next]), { input: 50, output: 5, unresolved: 0 });
  const first = { ...common, last: counts(500, 50), total: counts(500, 50) };
  assert.match(sessionTokens([first, missing, next]), { input: 550, output: 55, unresolved: 0 });
});

test("an earlier Codex response replayed on another turn does not reset the running total", () => {
  const first = { ...common, responseId: "resp-a", last: counts(10, 1), total: counts(10, 1) };
  const second = { ...first, responseId: "resp-b", total: counts(20, 2) };
  const third = { ...first, responseId: "resp-c", total: counts(30, 3) };
  assert.match(sessionTokens([first, second, { ...first, turn: "again" }, third]), {
    input: 30,
    output: 3,
  });
  assert.match(sessionTokens([first, { ...second, responseId: "resp-a" }, third]), {
    input: 20,
    output: 2,
  });
});

test("identified Codex reports can explain the whole rise across two models", () => {
  const first = { ...common, last: counts(10, 1), total: counts(10, 1) };
  const missing = { ...common, responseId: "resp-b", last: counts(20, 2, 10, 1) };

  const next = {
    ...common,
    responseId: "resp-c",
    model: "swift",
    last: counts(30, 3),
    total: counts(60, 6, 10, 1),
  };

  const result = modelResponses([first, missing, next]);
  assert.deepEqual(result.unusable, []);
  assert.match(result.responses, [
    { input: 10 },
    { model: "heron", input: 10, cacheRead: 10, output: 2 },
    { model: "swift", input: 30, output: 3 },
  ]);
});

test("an ID on a repeated total names the original Codex charge", () => {
  const original = { ...common, model: null, last: counts(10, 1), total: counts(10, 1) };
  const repeat = { ...original, at: "2026-06-04T10:00:00Z", responseId: "resp-a", model: "heron" };
  const { responses } = modelResponses([original, repeat]);
  assert.equal(responses.length, 1);
  assert.match(responses, [{ model: "heron", at: original.at, input: 10, output: 1 }]);
  assert(responses[0]?.copyKey);

  const reversed = modelResponses([
    { ...original, responseId: "resp-a" },
    { ...original, model: repeat.model, at: repeat.at },
  ]);

  assert.match(reversed.responses, [{ model: "heron", at: original.at, input: 10, output: 1 }]);
});
test("a late replay does not undo an already explained Codex rise", () => {
  const named = (responseId: string, n: number, total: number | null) => ({
    ...common,
    responseId,
    last: counts(n, n / 10),
    total: total === null ? null : counts(total, total / 10),
  });

  const events = [
    named("a", 10, 10),
    named("b", 20, null),
    named("c", 30, 60),
    named("b", 20, 30),
    named("d", 40, 100),
  ];

  assert.match(sessionTokens(events), { input: 100, output: 10, unresolved: 0 });

  const unnamed = events.map((event, i) =>
    i === 3 ? { ...common, last: event.last, total: event.total } : event,
  );

  assert.match(sessionTokens(unnamed), { input: 100, output: 10, unresolved: 0 });
});

test("a running total can confirm an identified report after the agent has consumed its ID", () => {
  const first = { ...common, last: counts(10, 1), total: counts(10, 1) };
  const pending = { ...common, responseId: "resp-b", last: counts(20, 2) };
  const repeat = { ...common, model: null, last: pending.last, total: counts(30, 3) };
  const result = modelResponses([first, pending, repeat]);
  assert.match(result.responses, [{ input: 10 }, { input: 20, model: "heron" }]);
  assert(result.responses[1]?.copyKey);
  assert.match(sessionTokens([pending, { ...repeat, total: pending.last }]), {
    input: 20,
    output: 2,
    unresolved: 0,
  });
});

test("an inherited running total confirms a named report at the start of a resumed session", () => {
  const last = counts(10, 1);
  const pending = { ...common, last, responseId: "resp-a" };
  assert.match(sessionTokens([pending, { ...common, last, total: counts(110, 11) }]), {
    input: 10,
    output: 1,
    unresolved: 0,
  });
});
