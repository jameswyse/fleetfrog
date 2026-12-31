import { Array, Effect, Fiber, Latch, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import recorded from "@fleetfrog/protocol/domain/history.recorded.json" with { type: "json" };
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { authenticateClient } from "../../client/clientAuthenticationLive.ts";
import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { overlapWrites } from "../../persistence/testDatabase.ts";
import { PriceStore } from "../../settings/priceStore.ts";
import { readSnapshot } from "../historyHandlers.ts";
import { sessionLibrary } from "../testSessions.ts";
import { readStartedSessions } from "./readStartedTotals.ts";
import { readTimeline } from "./readTimeline.ts";

import type { Schema } from "effect";

import type { HistoryRead, SessionId } from "@fleetfrog/protocol/domain/history";

const model = "gpt-6.2-sol";
const time = (clock: string) => `2026-09-01T${clock}.000Z`;
const ask = (at: string, body: string) => ({ kind: "user", at: time(at), body });
const say = (at: string, body: string) => ({ kind: "assistant", at: time(at), model, body });

const call = (at: string, id: string, command: string) => ({
  kind: "call",
  at: time(at),
  model,
  call: id,
  name: "shell",
  body: JSON.stringify({ command }),
});

const result = (at: string, id: string, body = "done") => ({
  kind: "result",
  at: time(at),
  call: id,
  body,
});

const tokenMeter = () => {
  let total = { input: 0, output: 0, cached: 0, reasoning: 0 };

  return (at: string, turn: string, input: number, output: number) => {
    const last = { input, output, cached: 0, reasoning: 0 };
    total = { ...total, input: total.input + input, output: total.output + output };

    return { kind: "usage", at: time(at), model, turn, request: null, last, total };
  };
};

const tokensOf = (input: number, output: number) => ({
  input,
  cacheRead: 0,
  cacheWrite: 0,
  output,
  reasoning: 0,
});

const block = (at: string, message: string, output: number) => ({
  kind: "usage",
  at: time(at),
  model: "claude-opus-5-6",
  request: `request-${message}`,
  claude: { message, uncached: 100, cached: 50, cacheWrite: 0, output, reasoning: null },
  last: null,
  total: null,
});

const unpricedAdvice = (at: string, message: string) => {
  const { claude, ...report } = block(at, message, 5);

  return { ...report, model: "heron", claude: { ...claude, advisor: 0 } };
};

const unnamedBlock = (at: string) => ({
  ...block(at, "", 5),
  request: null,
  claude: { ...block(at, "", 5).claude, message: null },
});

const message = (at: string, id: string, output: number) => ({
  kind: "usage",
  at: time(at),
  model: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
  request: null,
  response: {
    message: id,
    uncached: 100,
    cached: 50,
    cacheWrite: null,
    output,
    reasoning: null,
  },
  last: null,
  total: null,
});

const uncountedAttempt = (at: string, id: string) => {
  const { response, ...report } = message(at, id, 0);

  return { ...report, response: { ...response, uncached: null, cached: null, output: null } };
};

const openRecording = Effect.fnUntraced(function* (events: readonly Schema.JsonObject[]) {
  const hub = yield* sessionLibrary;
  const [session] = yield* hub.record([{ at: time("10:00:00"), events }]);
  yield* hub.usageCounter.countStale;

  return { ...hub, session, client: hub.reader.client };
});

test(
  "a prompt's steps time each reply from the step before it and each tool from its call",
  liveEffect(() =>
    Effect.gen(function* () {
      const spent = tokenMeter();

      const { client, session } = yield* openRecording([
        ask("10:00:10", "Which pump?"),
        say("10:00:14", "I'll **look**."),
        call("10:00:15", "one", "ls pond"),
        call("10:00:15", "two", "pnpm test"),
        result("10:00:18", "one"),
        result("10:00:45", "two", "Exit code 2\nleaking"),
        spent("10:00:45", "first", 1000, 100),
        say("10:00:52", "The blue one."),
        spent("10:00:52", "second", 1200, 20),
      ]);

      const { startedAt, runs } = yield* client("PromptSteps", { session, at: 1 });
      const [run] = runs;

      assert.equal(startedAt, time("10:00:10"));
      assert.equal(runs.length, 1);
      assert.match(run, { session, ordinal: 1, parent: null, start: 0, end: 42_000 });
      assert.match(run.steps, [
        {
          kind: "reply",
          ordinal: 2,
          texts: [2],
          excerpt: "I'll look.",
          model,
          start: 0,
          end: 5000,
          tokens: { input: 1000, cached: 0, output: 100 },
        },
        { kind: "tool", ordinal: 3, result: 5, summary: "ls pond", start: 5000, end: 8000 },
        {
          kind: "tool",
          ordinal: 4,
          result: 6,
          summary: "pnpm test",
          start: 5000,
          end: 35_000,
          failure: { exitCode: 2 },
        },
        { kind: "reply", ordinal: 8, texts: [8], start: 35_000, end: 42_000 },
      ]);
      assert.equal(run.steps.length, 4);
    }),
  ),
);

test(
  "the blocks of one message are one reply even when a result lands between them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        ask("10:00:00", "Which pump?"),
        { kind: "gap", at: time("10:00:03") },
        block("10:00:03", "one", 5),
        say("10:00:04", "Both."),
        block("10:00:04", "one", 9),
        call("10:00:05", "a", "ls"),
        block("10:00:05", "one", 12),
        result("10:00:06", "a"),
        call("10:00:07", "b", "pwd"),
        block("10:00:07", "one", 40),
        result("10:00:09", "b"),
        block("10:00:12", "two", 7),
        ask("10:05:00", "And the valve?"),
        say("10:05:04", "The red one."),
        block("10:05:04", "three", 900),
        unpricedAdvice("10:05:04", "three"),
        unnamedBlock("10:05:05"),
      ]);

      const first = yield* client("PromptSteps", { session, at: 1 });
      const { runs } = first;

      assert.match(
        runs[0].steps.map(({ kind, start, end }) => [kind, start, end]),
        [
          ["reply", 0, 7000],
          ["tool", 5000, 6000],
          ["tool", 7000, 9000],
          ["reply", 9000, 12_000],
        ],
      );
      assert.match(runs[0].steps[0], {
        texts: [4],
        tokens: { input: 150, cached: 50, output: 40 },
      });

      const totals = yield* client("PromptTotals", { session });
      const valve = yield* client("PromptSteps", { session, at: 14 });

      assert.match(totals, [
        { ordinal: 1, cost: { complete: true } },
        { ordinal: 13, cost: { complete: false } },
      ]);
      assert.match(valve.runs[0], {
        cost: { complete: false },
        steps: [{ cost: { complete: false } }],
      });

      for (const [index, { runs: steps }] of [first, valve].entries()) {
        assert.close(steps[0].cost?.known ?? 0, totals[index]?.cost?.known ?? 1, 1e-9);
      }
    }),
  ),
);

test(
  "a report that comes with a whole message belongs to that message, and the calls after it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        ask("10:00:00", "Which pump?"),
        message("10:00:04", "one", 20),
        call("10:00:05", "a", "ls"),
        result("10:00:06", "a"),
        call("10:00:07", "b", "pwd"),
        result("10:00:09", "b"),
        message("10:00:14", "two", 25),
        message("10:00:15", "two", 30),
        call("10:00:15", "c", "pnpm test"),
        result("10:00:17", "c", `${"drip\n".repeat(400)}[exit code: 1]`),
        say("10:00:21", "The blue one."),
        message("10:00:21", "three", 40),
      ]);

      const { runs } = yield* client("PromptSteps", { session, at: 1 });

      assert.deepEqual(
        runs[0].steps.map((step) => [
          step.start,
          step.end,
          step.kind === "reply" ? step.tokens?.output : step.kind === "tool" && step.summary,
        ]),
        [
          [0, 4000, 20],
          [5000, 6000, "ls"],
          [7000, 9000, "pwd"],
          [9000, 15_000, 30],
          [15_000, 17_000, "pnpm test"],
          [17_000, 21_000, 40],
        ],
      );
      assert.match(runs[0].steps[4], { failure: { exitCode: 1 } });
    }),
  ),
);

test(
  "Grok Build counts a run in the session without assigning its cost or a reply to either prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;

      const [session] = yield* hub.record([
        {
          tool: "grok-build",
          events: [
            ...recorded["grok-build"].slice(1),
            { kind: "user", body: "Only count ripe lemons." },
            { kind: "assistant", body: "Twelve are ripe." },
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const outline = yield* client("Outline", { session });
      const totals = yield* client("PromptTotals", { session });

      assert.close(outline.cost?.known ?? 0, 0.00036, 1e-10);
      assert.deepEqual(
        totals.map(({ ordinal, cost }) => [ordinal, cost]),
        [
          [2, null],
          [8, null],
        ],
      );

      const opening = yield* client("PromptSteps", { session, at: 0 });

      assert.deepEqual(opening.runs[0].steps, []);
      assert.equal(opening.runs[0].cost, null);
    }),
  ),
);

test(
  "a recorded DeepSeek session times its replies and agrees with its header's cost",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.deepseek.slice(1));
      const { runs } = yield* client("PromptSteps", { session, at: 1 });

      assert.match(runs[0].steps, [
        { kind: "reply", start: 0, end: 100, tokens: { input: 500, cached: 400, output: 20 } },
        { kind: "tool", name: "read", start: 200, end: 300, failure: null },
        { kind: "reply", start: 300, end: 400, excerpt: "There are 42 mangoes.", tokens: null },
      ]);

      const { cost } = yield* client("Outline", { session });
      const [total] = yield* client("PromptTotals", { session });

      assert.match(cost, { complete: false });
      assert.deepEqual(total?.cost, cost);
      assert.deepEqual(runs[0].cost, cost);
    }),
  ),
);

test(
  "every step of a recorded DeepSeek session leads to something its conversation shows",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.deepseek.slice(1));
      const { runs } = yield* client("PromptSteps", { session, at: 1 });
      const { entries } = yield* client("Conversation", { session, from: 0 });
      const shown = new Set(entries.map(({ ordinal }) => ordinal));

      assert.deepEqual(
        runs[0].steps.map(({ ordinal }) => shown.has(ordinal)),
        [true, true, true],
      );
    }),
  ),
);

test(
  "tokens Pi spent in the background count in the session without looking like a reply to a prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.pi);
      const { cost } = yield* client("Outline", { session });
      const totals = yield* client("PromptTotals", { session });

      const steps = yield* Effect.forEach([totals.at(1), totals.at(-1)], (prompt) =>
        client("PromptSteps", { session, at: prompt?.ordinal ?? 0 }).pipe(
          Effect.map(({ runs }) =>
            runs[0].steps.map((step) => (step.kind === "tool" ? step.name : step.kind)),
          ),
        ),
      );

      assert.deepEqual(steps, [
        ["reply", "edit", "bash", "read", "reply", "compaction"],
        ["reply"],
      ]);
      assert.deepEqual(
        totals.filter((total) => total.cost?.complete === false),
        [],
      );
      assert.match(cost, { complete: false });
    }),
  ),
);

test(
  "each OpenCode prompt has its own replies and calls, and a compaction isn't a reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.opencode);
      const totals = yield* client("PromptTotals", { session });

      const steps = yield* Effect.forEach(totals, (prompt) =>
        client("PromptSteps", { session, at: prompt.ordinal }).pipe(
          Effect.map(({ runs }) =>
            runs[0].steps.map((step) => (step.kind === "tool" ? step.name : step.kind)),
          ),
        ),
      );

      assert.deepEqual(steps, [
        ["reply", "shell", "shell", "reply", "edit", "read", "write", "reply"],
        ["reply", "subagent", "reply", "reply", "compaction"],
        ["reply"],
        [],
        ["reply", "shell"],
        ["reply", "shell"],
      ]);

      const [first] = totals;
      assert(first);
      const { runs } = yield* client("PromptSteps", { session, at: first.ordinal });

      const toolTimes = runs[0].steps.flatMap((step) =>
        step.kind === "tool" && step.start !== null && step.end !== null
          ? [step.end - step.start]
          : [],
      );

      assert.deepEqual(toolTimes, [141, 133, 31, 21, 18]);
    }),
  ),
);

test(
  "each Kimi Code prompt has its own replies and calls, and a compaction isn't a reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded["kimi-code"]);
      const totals = yield* client("PromptTotals", { session });

      const steps = yield* Effect.forEach(totals, (prompt) =>
        client("PromptSteps", { session, at: prompt.ordinal }).pipe(
          Effect.map(({ runs }) =>
            runs[0].steps.map((step) => (step.kind === "tool" ? step.name : step.kind)),
          ),
        ),
      );

      assert.deepEqual(steps, [
        ["reply", "Read", "Read", "reply", "Edit", "Write", "reply"],
        ["reply", "Bash", "Bash", "Bash", "reply"],
        ["reply", "Agent", "Bash", "reply"],
        ["reply", "reply", "compaction"],
        ["reply"],
        ["reply", "Bash"],
        [],
      ]);
    }),
  ),
);

test(
  "ZCode groups parallel tools with their reply and keeps a workflow launch as a prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.zcode);
      const totals = yield* client("PromptTotals", { session });

      const steps = yield* Effect.forEach(totals, (prompt) =>
        client("PromptSteps", { session, at: prompt.ordinal }).pipe(
          Effect.map(({ runs }) =>
            runs[0].steps.map((step) => (step.kind === "tool" ? step.name : step.kind)),
          ),
        ),
      );

      assert.deepEqual(steps, [
        ["reply", "Bash", "Agent", "reply", "compaction"],
        ["reply", "Edit", "reply"],
        ["reply"],
      ]);
    }),
  ),
);

test(
  "each Antigravity prompt has its own replies and calls, and a compaction isn't a reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording(recorded.antigravity);
      const totals = yield* client("PromptTotals", { session });

      const steps = yield* Effect.forEach(totals, (prompt) =>
        client("PromptSteps", { session, at: prompt.ordinal }).pipe(
          Effect.map(({ runs }) =>
            runs[0].steps.map((step) => (step.kind === "tool" ? step.name : step.kind)),
          ),
        ),
      );

      const [first, second, third] = steps;

      assert.deepEqual(first, [
        "reply",
        "run_command",
        "reply",
        "view_file",
        "list_dir",
        "reply",
        "write_to_file",
        "reply",
        "replace_file_content",
        "reply",
        "run_command",
        "reply",
        "run_command",
        "reply",
        "invoke_subagent",
        "reply",
      ]);
      assert.deepEqual(second, ["compaction", "reply", "grep_search", "reply"]);
      assert.deepEqual(third, []);
    }),
  ),
);

test(
  "a prompt whose report has no time costs the same opened as it does in the list",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        ask("10:00:00", "Which pump?"),
        say("10:00:04", "The blue one."),
        message("10:00:04", "one", 20),
        ask("10:05:00", "And the valve?"),
        say("10:05:04", "The red one."),
        { ...message("10:05:04", "two", 40), at: null },
      ]);

      const [, valve] = yield* client("PromptTotals", { session });
      const { runs } = yield* client("PromptSteps", { session, at: 4 });

      assert(valve);
      assert.match(valve, { ordinal: 4, cost: { complete: true } });
      assert.deepEqual(runs[0].cost, valve.cost);
    }),
  ),
);

test(
  "a subagent with only a report that can't be counted leaves its prompt's cost incomplete everywhere",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;

      const costs = yield* Effect.forEach(
        [uncountedAttempt("10:00:09", "failed"), unnamedBlock("10:00:09")],
        Effect.fnUntraced(function* (report, index) {
          const [parent] = yield* hub.record([
            {
              at: time("10:00:00"),
              events: [
                ask("10:00:00", "Fix the pump"),
                say("10:00:04", "Looking."),
                message("10:00:04", `looked-${index}`, 20),
              ],
            },
          ]);

          yield* hub.record([{ at: time("10:00:05"), parent, events: [report] }]);
          yield* hub.usageCounter.countStale;

          const { cost } = yield* client("Outline", { session: parent });
          const [total] = yield* client("PromptTotals", { session: parent });
          const { runs } = yield* client("PromptSteps", { session: parent, at: 1 });

          return {
            complete: [cost, total?.cost, runs[0].cost].map((part) => part?.complete),
            ends: [total?.duration, runs[0].end],
          };
        }),
      );

      const everywhere = { complete: [false, false, false], ends: [9000, 9000] };

      assert.deepEqual(costs, [everywhere, everywhere]);
    }),
  ),
);

test(
  "without token reports, a reply still ends where its tool starts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        ask("10:00:00", "Which pump?"),
        say("10:00:02", "I'll look."),
        call("10:00:03", "look", "ls pond"),
        result("10:00:10", "look"),
        say("10:00:14", "The blue one."),
      ]);

      const { runs } = yield* client("PromptSteps", { session, at: 1 });

      assert.match(
        runs[0].steps.map((step) => [step.kind, step.start, step.end]),
        [
          ["reply", 0, 3000],
          ["tool", 3000, 10_000],
          ["reply", 10_000, 14_000],
        ],
      );
    }),
  ),
);

test(
  "a time that is missing or runs backwards is unknown",
  liveEffect(() =>
    Effect.gen(function* () {
      const spent = tokenMeter();

      const { client, session } = yield* openRecording([
        ask("10:00:10", "Which pump?"),
        { ...say("10:00:12", "This one."), at: null },
        call("10:00:20", "back", "ls"),
        result("10:00:18", "back"),
        spent("10:00:20", "first", 1000, 100),
        call("10:00:21", "never", "sleep 1"),
        call("10:00:05", "early", "pwd"),
        result("10:00:22", "early"),
        say("10:00:30", "Done."),
        call("10:00:31", "lost", "sleep 2"),
        spent("10:00:31", "second", 1000, 100),
        say("10:00:40", "Still done."),
      ]);

      const { runs } = yield* client("PromptSteps", { session, at: 1 });

      assert.match(
        runs[0].steps.map(({ kind, start, end }) => [kind, start, end]),
        [
          ["reply", 0, 10_000],
          ["tool", 10_000, null],
          ["reply", null, 11_000],
          ["tool", 11_000, null],
          ["tool", null, 12_000],
          ["reply", 12_000, 21_000],
          ["tool", 21_000, null],
          ["reply", null, 30_000],
        ],
      );
    }),
  ),
);

test(
  "prompt totals add up to the session's cost, with each subagent under the prompt that was running",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const spent = tokenMeter();

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            say("10:00:02", "Warming up."),
            spent("10:00:02", "warm", 100, 10),
            ask("10:01:00", "Fix the pump"),
            call("10:01:05", "spawn", "spawn"),
            result("10:01:06", "spawn"),
            spent("10:01:06", "first", 1000, 100),
            ask("10:05:00", "And the valve"),
            say("10:05:10", "Done."),
            spent("10:05:10", "second", 3000, 300),
            ask("10:09:00", "Thanks"),
          ],
        },
      ]);

      const helperSpent = tokenMeter();

      const [helper] = yield* hub.record([
        {
          at: time("10:01:06"),
          parent,
          events: [
            ask("10:01:06", "Check the seal"),
            say("10:03:00", "Sealed."),
            helperSpent("10:03:00", "helper-1", 500, 50),
            ask("10:05:03", "Check it again"),
            say("10:06:00", "Still sealed."),
            helperSpent("10:06:00", "helper-2", 700, 70),
          ],
        },
      ]);

      const [nested] = yield* hub.record([
        {
          at: time("10:02:00"),
          parent: helper,
          events: [say("10:07:30", "Measured."), tokenMeter()("10:07:30", "nested", 900, 90)],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const { cost } = yield* client("Outline", { session: parent });
      const totals = yield* client("PromptTotals", { session: parent });

      assert(cost);
      assert.deepEqual(
        totals.map(({ cost: _, ...total }) => total),
        [
          { ordinal: 0, startedAt: time("10:00:00"), duration: 2000, ownDuration: 2000 },
          { ordinal: 3, startedAt: time("10:01:00"), duration: 390_000, ownDuration: 6000 },
          { ordinal: 7, startedAt: time("10:05:00"), duration: 60_000, ownDuration: 10_000 },
          { ordinal: 10, startedAt: time("10:09:00"), duration: null, ownDuration: 0 },
        ],
      );
      assert(totals.every(({ cost: part }) => part?.complete !== false));
      assert.close(
        totals.reduce((sum, { cost: part }) => sum + (part?.known ?? 0), 0),
        cost.known,
        1e-9,
      );

      const steps = yield* Effect.forEach(totals, ({ ordinal }) =>
        client("PromptSteps", { session: parent, at: ordinal }),
      );

      assert.deepEqual(
        steps.map(({ runs }) => runs.map((run) => [run.session, run.ordinal, run.parent])),
        [
          [[parent, 0, null]],
          [
            [parent, 3, null],
            [helper, 1, 0],
            [nested, 0, 1],
          ],
          [
            [parent, 7, null],
            [helper, 4, 0],
          ],
          [[parent, 10, null]],
        ],
      );

      for (const [index, { runs }] of steps.entries()) {
        const total = totals[index];
        assert(total);
        assert.close(runs[0].cost?.known ?? 0, total.cost?.known ?? 0, 1e-9);
        assert.equal(runs[0].end, total.duration);
      }
    }),
  ),
);

test(
  "a parent's prompt is complete when its usage counts in the subagent that copied it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const [parent] = yield* hub.record([
        {
          tool: "claude-code",
          at: time("10:00:00"),
          events: [
            ask("10:00:00", "Fix the pump"),
            block("10:00:09", "first", 100),
            say("10:00:09", "Looking."),
          ],
        },
      ]);

      yield* hub.record([
        {
          tool: "claude-code",
          at: time("10:00:20"),
          parent,
          events: [
            ask("10:00:00", "Fix the pump"),
            block("10:00:09", "first", 150),
            say("10:00:40", "Sealed."),
            block("10:00:40", "own", 50),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const whole = { tokens: { input: 200, output: 200 }, complete: true };
      assert.match(yield* hub.reader.client("Timeline", { session: parent, order: "time" }), {
        total: whole,
        prompts: [whole],
      });
    }),
  ),
);

test(
  "a subagent that starts with a copy of its parent's history shows only its own work",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const spent = tokenMeter();

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            ask("10:00:00", "Fix the pump"),
            say("10:00:09", "Looking."),
            spent("10:00:09", "first", 1000, 100),
            call("10:00:20", "spawn", "spawn"),
            result("10:00:21", "spawn"),
            spent("10:00:21", "second", 2000, 200),
          ],
        },
      ]);

      const forkSpent = tokenMeter();

      const [fork] = yield* hub.record([
        {
          at: time("10:00:20"),
          parent,
          events: [
            ask("10:00:20", "Fix the pump"),
            say("10:00:20", "Looking."),
            forkSpent("10:00:20", "first", 1000, 100),
            { kind: "developer", at: time("10:00:20"), body: "You are a helper." },
            say("10:00:40", "Sealed."),
            forkSpent("10:00:40", "own", 1500, 150),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const { runs } = yield* client("PromptSteps", { session: parent, at: 1 });

      assert.match(
        runs.map((run) => [run.session, run.ordinal, run.start, run.end, run.steps.length]),
        [
          [parent, 1, 0, 40_000, 3],
          [fork, 4, 20_000, 40_000, 1],
        ],
      );

      assert.match(yield* client("Timeline", { session: parent, order: "time" }), {
        total: { tokens: tokensOf(4500, 450), complete: true },
        prompts: [{ complete: true, started: [{ session: fork, complete: true }] }],
      });

      const partial = { tokens: tokensOf(1500, 150), complete: false };
      assert.match(yield* client("Timeline", { session: fork, order: "time" }), {
        total: partial,
        prompts: [partial],
      });

      const alone = yield* client("PromptSteps", { session: fork, at: 1 });

      assert.match(
        alone.runs[0].steps.map((step) => step.kind === "reply" && step.cost === "elsewhere"),
        [true, false],
      );
    }),
  ),
);

test(
  "a timeline counts copied usage only in the original, and says the fork's figures are incomplete",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const read = (session: typeof SessionId.Type) =>
        hub.reader.client("Timeline", { session, order: "time" });

      const opening = [
        ask("10:00:00", "Fix the pump"),
        say("10:00:09", "Looking."),
        tokenMeter()("10:00:09", "first", 1000, 100),
      ];

      const [parent] = yield* hub.record([{ at: time("10:00:00"), events: opening }]);
      const forkSpent = tokenMeter();

      const [fork] = yield* hub.record([
        {
          at: time("10:00:10"),
          parent,
          events: [
            ask("10:00:10", "Fix the pump"),
            say("10:00:10", "Looking."),
            forkSpent("10:00:10", "first", 1000, 100),
            { kind: "developer", at: time("10:00:10"), body: "You are a helper." },
            ask("10:00:11", "Check the seal"),
            forkSpent("10:00:40", "own", 500, 50),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const whole = { tokens: tokensOf(1500, 150), complete: true };
      assert.match(yield* read(parent), { total: whole, prompts: [whole] });
      assert.match(yield* read(fork), {
        total: { tokens: tokensOf(500, 50), complete: false },
        prompts: [
          { tokens: null, complete: false },
          { tokens: tokensOf(500, 50), complete: true },
        ],
      });
      assert.match(yield* hub.reader.client("StartedTotals", { session: parent }), [
        { session: fork, working: [{ from: time("10:00:11"), to: time("10:00:40") }] },
      ]);
    }),
  ),
);

test(
  "a subagent prompted right after its copied history is one row",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const opening = [
        ask("10:00:00", "Fix the pump"),
        say("10:00:09", "Looking."),
        tokenMeter()("10:00:09", "first", 1000, 100),
      ];

      const [parent] = yield* hub.record([{ at: time("10:00:00"), events: opening }]);

      const [fork] = yield* hub.record([
        {
          at: time("10:00:10"),
          parent,
          events: [...opening, ask("10:00:10", "Check the seal"), say("10:00:40", "Sealed.")],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const { runs } = yield* hub.reader.client("PromptSteps", { session: parent, at: 1 });

      assert.match(
        runs.map((run) => [run.session, run.ordinal, run.start, run.end]),
        [
          [parent, 1, 0, 40_000],
          [fork, 4, 10_000, 40_000],
        ],
      );

      assert.match(yield* hub.reader.client("StartedTotals", { session: parent }), [
        {
          session: fork,
          kind: "subagent",
          startedAt: time("10:00:09"),
          activeAt: time("10:00:40"),
        },
      ]);
    }),
  ),
);

test(
  "a report that covers a whole run belongs to all the model did since the prompt, with unknown times",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const undated = <Timed>(event: Timed) => ({ ...event, at: null });

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            undated(ask("10:00:00", "Fix the pump")),
            undated(say("10:00:00", "Looking.")),
            undated(call("10:00:00", "look", "ls")),
            undated(call("10:00:00", "seal", "seal")),
            undated(say("10:00:00", "Sealed.")),
            message("10:05:00", "run-1", 40),
            undated(ask("10:00:00", "And the valve")),
            undated(call("10:00:00", "valve", "turn")),
            undated(say("10:00:00", "Turned.")),
            message("11:05:00", "run-2", 70),
          ],
        },
      ]);

      const [helper] = yield* hub.record([
        { at: null, parent, events: [undated(say("10:00:00", "Measured."))] },
      ]);

      yield* hub.usageCounter.countStale;

      const { cost } = yield* client("Outline", { session: parent });
      const totals = yield* client("PromptTotals", { session: parent });

      assert(cost);
      assert.deepEqual(
        totals.map(({ ordinal, duration }) => [ordinal, duration]),
        [
          [1, null],
          [7, null],
        ],
      );
      assert.close(
        totals.reduce((sum, { cost: part }) => sum + (part?.known ?? 0), 0),
        cost.known,
        1e-9,
      );

      const [first, second] = yield* Effect.all([
        client("PromptSteps", { session: parent, at: 1 }),
        client("PromptSteps", { session: parent, at: 7 }),
      ]);

      const unknown = { start: null, end: null };

      assert.deepEqual(
        [first, second].map(({ runs }) => runs.map(({ session }) => session)),
        [[parent, helper], [parent]],
      );
      assert.match(first.runs[0].steps, [
        { kind: "reply", ...unknown, texts: [2, 5], tokens: { input: 150, output: 40 } },
        { kind: "tool", ordinal: 3, ...unknown, result: null, failure: null },
        { kind: "tool", ordinal: 4, ...unknown, result: null, failure: null },
      ]);
      assert.match(second.runs[0].steps, [
        { kind: "reply", ...unknown, texts: [9], tokens: { input: 150, output: 70 } },
        { kind: "tool", ordinal: 8, ...unknown, result: null, failure: null },
      ]);
    }),
  ),
);

test(
  "a prompt whose events all carry one time took an unknown time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        ask("10:00:09", "Seal the lid"),
        call("10:00:09", "seal", "seal"),
        say("10:00:09", "Sealed."),
      ]);

      assert.match(yield* client("PromptTotals", { session }), [
        { ordinal: 1, startedAt: time("10:00:09"), duration: null, ownDuration: null },
      ]);
    }),
  ),
);

test(
  "a session without prompts is one stretch of work",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        say("10:00:09", "Sealed."),
        tokenMeter()("10:00:09", "one", 1000, 100),
      ]);

      assert.match(yield* client("PromptTotals", { session }), [{ ordinal: 0, duration: 9000 }]);
      assert.match((yield* client("PromptSteps", { session, at: 0 })).runs[0].steps, [
        { kind: "reply", start: 0, end: 9000 },
      ]);
      assert.match((yield* client("Timeline", { session, order: "time" })).prompts, [
        { ordinal: 0, text: null },
      ]);
    }),
  ),
);

test(
  "a timeline leaves out subagents the reader can't open",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const work = [ask("10:00:00", "Fix the pump"), say("10:00:09", "Sealed.")];
      const [parent] = yield* hub.record([{ at: time("10:00:00"), events: work }]);

      const [hidden] = yield* hub.record([
        { at: time("10:00:00"), parent, project: hub.otherProject, events: work },
      ]);

      const sessions = client("PromptSteps", { session: parent, at: 1 }).pipe(
        Effect.map(({ runs }) => Array.map(runs, (run) => run.session)),
      );

      const started = client("StartedTotals", { session: parent }).pipe(
        Effect.map((totals) => totals.map(({ session }) => session)),
      );

      assert.deepEqual([yield* sessions, yield* started], [[parent, hidden], [hidden]]);
      yield* hub.limitReader([hub.project]);
      assert.deepEqual([yield* sessions, yield* started], [[parent], []]);
      assert.equal(
        (yield* Effect.flip(client("PromptTotals", { session: hidden })))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "a started session shows when it worked on each prompt, and nothing when a time is missing",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const at = time("10:00:00");
      const [parent] = yield* hub.record([{ at, events: [ask("10:00:00", "Fix the pump")] }]);

      const [helper, undated, atOnce, untimed] = yield* hub.record([
        {
          at,
          parent,
          events: [
            ask("10:00:00", "Measure the seal"),
            say("10:02:00", "Measured."),
            ask("10:30:00", "Thanks"),
            ask("10:40:00", "Measure it again"),
            say("10:41:00", "Measured again."),
          ],
        },
        {
          at,
          parent,
          events: [
            ask("10:00:00", "Measure the valve"),
            { ...say("10:02:00", "Measured."), at: null },
            ask("10:40:00", "Measure it again"),
            say("10:41:00", "Measured again."),
          ],
        },
        {
          at,
          parent,
          events: [
            ask("10:00:00", "Measure the pipe"),
            say("10:00:00", "Measured."),
            ask("10:00:00", "Measure it again"),
            say("10:00:00", "Measured again."),
          ],
        },
        {
          at,
          parent,
          events: [
            ask("10:00:00", "Measure the drain"),
            say("10:02:00", "Measured."),
            ask("10:40:00", "Measure it again"),
            say("10:40:00", "Measured again."),
          ],
        },
      ]);

      assert(undated && atOnce && untimed);
      const totals = yield* hub.reader.client("StartedTotals", { session: parent });
      const working = new Map(totals.map((started) => [started.session, started.working]));

      assert.deepEqual(working.get(helper), [
        { from: time("10:00:00"), to: time("10:02:00") },
        { from: time("10:40:00"), to: time("10:41:00") },
      ]);
      assert.deepEqual(working.get(atOnce), [{ from: at, to: at }]);
      assert.deepEqual([working.get(undated), working.get(untimed)], [null, null]);
    }),
  ),
);

test(
  "started sessions and their costs leave out what the reader can't open and everything beneath it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const at = time("10:00:00");

      const [parent] = yield* hub.record([{ at, events: [ask("10:00:00", "Fix the pump")] }]);

      const [helper] = yield* hub.record([
        { at, parent, events: [tokenMeter()("10:00:05", "helper", 1000, 100)] },
      ]);

      const [hidden] = yield* hub.record([
        {
          at,
          parent: helper,
          project: hub.otherProject,
          events: [tokenMeter()("10:00:09", "hidden", 1000, 100)],
        },
      ]);

      const [beneath] = yield* hub.record([
        { at, parent: hidden, events: [ask("10:00:09", "Hold the lamp")] },
      ]);

      yield* hub.usageCounter.countStale;

      const read = client("StartedTotals", { session: parent });
      const everything = yield* read;
      yield* hub.limitReader([hub.project]);
      const [limited, ...others] = yield* read;

      assert.deepEqual(
        new Map(everything.map(({ session, startedBy }) => [session, startedBy])),
        new Map([
          [helper, null],
          [hidden, helper],
          [beneath, hidden],
        ]),
      );
      assert.deepEqual([limited?.session, others], [helper, []]);

      const whole = everything.find(({ session }) => session === helper);
      assert(whole?.cost && limited?.cost);
      assert.close(limited.cost.known, whole.cost.known / 2, 1e-9);
    }),
  ),
);

const threadCall = (at: string, thread: string) => [
  {
    ...call(at, "thread", ""),
    name: "mcp__t3-code__orchestrator_capabilities",
    body: "{}",
  },
  result(
    at,
    "thread",
    JSON.stringify({ parentThreadId: thread, inheritedProviderInstanceId: "codex" }),
  ),
];

test(
  "a timeline ranks prompts by cost and lists what each one started without counting it twice",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const { client } = hub.reader;
      const spent = tokenMeter();

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            ask("10:01:00", "Fix the pump"),
            ...threadCall("10:01:05", "orchard"),
            spent("10:01:06", "first", 1000, 100),
            ask("10:05:00", "And the valve"),
            say("10:05:10", "Done."),
            spent("10:05:10", "second", 3000, 300),
            ask("10:09:00", "Thanks"),
            say("10:09:10", "Any time."),
            spent("10:09:10", "third", 20, 2),
          ],
        },
      ]);

      const helperSpent = tokenMeter();

      const [helper] = yield* hub.record([
        {
          at: time("10:01:06"),
          parent,
          events: [
            ask("10:01:06", "Check the seal"),
            helperSpent("10:03:00", "helper-1", 9000, 900),
            ask("10:05:03", "Check it again"),
            helperSpent("10:06:00", "helper-2", 700, 70),
          ],
        },
      ]);

      yield* hub.record([
        {
          at: time("10:02:00"),
          parent: helper,
          events: [tokenMeter()("10:07:30", "nested", 500, 50)],
        },
      ]);

      const [elsewhere] = yield* hub.record([
        {
          at: time("10:06:00"),
          project: hub.otherProject,
          events: [
            ask(
              "10:06:00",
              '[T3 Code: the agent in T3 thread "orchard" sent this message, not the user.]\n\nDrain it',
            ),
            tokenMeter()("10:06:30", "app", 60_000, 6000),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const started = (scope: "apps" | "all") =>
        SqlClient.SqlClient.use((sql) =>
          readStartedSessions(
            { owner: hub.account, projects: "all" },
            sql`${[parent]}::uuid[]`,
            scope,
          ),
        ).pipe(Effect.provide(hub.database));

      const all = yield* started("all");
      assert.deepEqual(
        yield* started("apps"),
        all.filter(({ kind }) => kind === "app"),
      );

      const read = (input: Omit<HistoryRead["Timeline"], "session" | "order"> = {}) =>
        client("Timeline", { session: parent, order: "cost", ...input });

      const { total, prompts, after } = yield* read();
      const [pump, valve, thanks] = prompts;
      const { cost } = yield* client("Outline", { session: parent });

      assert(pump && valve && thanks && cost);
      assert.equal(after, null);
      assert.deepEqual(total, {
        prompts: 3,
        tokens: tokensOf(14_220, 1422),
        cost: cost.known,
        complete: true,
      });
      assert.close(
        prompts.reduce((sum, prompt) => sum + (prompt.cost ?? 0), 0),
        cost.known,
        1e-9,
      );
      assert.match(prompts, [
        {
          ordinal: 1,
          startedAt: time("10:01:00"),
          duration: 390_000,
          tokens: tokensOf(10_500, 1050),
          complete: true,
          startedCount: 1,
          started: [
            {
              session: helper,
              kind: "subagent",
              startedAt: time("10:01:06"),
              tokens: tokensOf(9500, 950),
            },
          ],
        },
        {
          ordinal: 5,
          tokens: tokensOf(3700, 370),
          startedCount: 2,
          started: [
            {
              session: elsewhere,
              kind: "app",
              startedAt: time("10:06:00"),
              tokens: tokensOf(60_000, 6000),
            },
            { session: helper, kind: "subagent", tokens: tokensOf(700, 70) },
          ],
        },
        { ordinal: 8, tokens: tokensOf(20, 2), startedCount: 0, started: [] },
      ]);

      const first = yield* read({ limit: 2 });
      assert.deepEqual([first.prompts, first.after], [[pump, valve], 5]);
      assert.deepEqual(yield* read({ limit: 2, after: 5 }), {
        total,
        numbering: 0,
        prompts: [thanks],
        after: null,
        latest: null,
        earlierCopies: [],
      });

      const inTime = yield* client("Timeline", {
        session: parent,
        order: "time",
        after: 1,
        limit: 1,
      });

      assert.deepEqual([inTime.prompts, inTime.after], [[valve], 5]);

      yield* hub.limitReader([hub.project]);
      const limited = yield* read();
      assert.match(limited.prompts[1], {
        ordinal: 5,
        startedCount: 1,
        started: [{ session: helper }],
      });
      assert.equal(
        (yield* Effect.flip(client("Timeline", { session: elsewhere, order: "cost" })))._tag,
        "Denied",
      );
    }),
  ),
);

const recordingForReader = Effect.gen(function* () {
  const hub = yield* openRecording([
    ask("10:00:00", "Check the pump"),
    tokenMeter()("10:00:30", "seal", 100, 20),
  ]);

  yield* hub.limitReader([hub.project]);

  const caller = yield* authenticateClient(`Bearer ${hub.reader.env.FLEETFROG_TOKEN}`, null).pipe(
    Effect.provide(Layer.merge(ChangeNotices.layer, hub.database)),
  );

  const input = { session: hub.session, order: "time" } as const;
  const read = hub.client("Timeline", input);

  return { ...hub, caller, input, read };
});

for (const change of ["replacement", "move", "deletion"] as const) {
  test(
    `the timeline keeps one snapshot across a session ${change} and checks the next request again`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { caller, input, read, session, database, sql, account, otherProject } =
          yield* recordingForReader;

        const started = yield* Latch.make();

        const write = {
          replacement: sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`update history_sessions set target=target+1 where session=${session}`;
              yield* sql`update history_events set body='Check the valve' where session=${session} and prompt`;
            }),
          ),
          move: sql`update history_sessions set assigned_project=${otherProject} where session=${session}`,
          deletion: sql`select purge_codex_session(${account},${session})`,
        }[change];

        const writer = yield* started.await.pipe(Effect.andThen(write), Effect.forkScoped);

        const timeline = yield* readSnapshot((reader) =>
          Effect.gen(function* () {
            yield* started.open;
            yield* Fiber.join(writer);

            return yield* readTimeline(reader, input);
          }),
        ).pipe(Effect.provideService(CurrentCaller, caller), Effect.provide(database));

        assert.match(timeline.prompts, [
          { text: "Check the pump", duration: 30_000, tokens: tokensOf(100, 20) },
        ]);

        if (change === "replacement") {
          assert.match((yield* read).prompts, [{ text: "Check the valve" }]);
        } else {
          assert.equal((yield* Effect.flip(read))._tag, "Denied");
        }
      }),
    ),
  );
}

test(
  "a timeline reader authenticated before revocation must still have access when the snapshot opens",
  liveEffect(() =>
    Effect.gen(function* () {
      const { caller, input, read, database, reader, sql } = yield* recordingForReader;

      const snapshot = readSnapshot((viewer) => readTimeline(viewer, input)).pipe(
        Effect.provideService(CurrentCaller, caller),
      );

      const [, denied] = yield* overlapWrites(
        sql`update project_grants set history_read=false,revision=revision+1 where id=${reader.id}`,
        Effect.flip(snapshot),
      ).pipe(Effect.provide(database));

      assert.equal(denied._tag, "Denied");
      assert.equal((yield* Effect.flip(read))._tag, "Denied");
    }),
  ),
);

test(
  "a subagent's one prompt uses today's prices and ends with its last action",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const [session] = yield* hub.record([
        { at: time("10:00:00"), events: [ask("10:00:00", "Check the pump")] },
      ]);

      const spent = tokenMeter();

      yield* hub.record([
        {
          parent: session,
          at: time("10:00:01"),
          events: [
            ask("10:00:10", "Check the seal"),
            { ...spent("10:00:20", "first", 258, 100), model: "heron" },
            { ...spent("10:16:00", "second", 1, 200), model: "heron" },
            say("10:16:10", "Sealed."),
            { kind: "system", at: time("10:16:30"), body: "Closed" },
          ],
        },
      ]);
      yield* hub.usageCounter.countStale;

      const timeline = hub.reader.client("Timeline", { session, order: "time" });
      assert.match((yield* timeline).prompts, [{ cost: null, complete: false }]);

      yield* PriceStore.use(({ update }) =>
        update({
          model: "heron",
          price: { input: 0.5272124567039568, output: 0, cacheRead: null, cacheWrite: null },
        }),
      ).pipe(Effect.provide(PriceStore.layer.pipe(Layer.provide(hub.database))));

      const charged = { cost: 0.00013654802628632482, complete: true, tokens: tokensOf(259, 300) };
      assert.match((yield* timeline).prompts, [
        { ...charged, duration: 970_000, started: [charged] },
      ]);
      assert.match(yield* hub.reader.client("PromptTotals", { session }), [
        {
          duration: 970_000,
          ownDuration: 0,
          cost: { known: charged.cost, complete: true },
        },
      ]);
    }),
  ),
);

test(
  "a Pi subagent's background tokens count only towards the session total",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const [session] = yield* hub.record([
        { at: time("10:00:00"), events: [ask("10:00:00", "Check the pump")] },
      ]);

      yield* hub.record([
        {
          parent: session,
          tool: "pi",
          at: time("10:00:01"),
          events: [
            ask("10:00:10", "Check the seal"),
            message("10:00:20", "seal", 20),
            { ...message("10:00:30", "title", 5), background: true },
          ],
        },
      ]);
      yield* hub.usageCounter.countStale;

      const { total, prompts } = yield* hub.reader.client("Timeline", { session, order: "time" });
      assert.match(total.tokens, { input: 200, cacheRead: 100, output: 25 });
      assert.match(prompts, [{ tokens: { input: 100, cacheRead: 50, output: 20 } }]);
    }),
  ),
);

test(
  "a subagent's work before its only prompt stays with the earlier parent prompt",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const [session] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [ask("10:00:00", "Check the pump"), ask("10:01:00", "And the valve")],
        },
      ]);

      const spent = tokenMeter();

      yield* hub.record([
        {
          parent: session,
          at: time("10:00:01"),
          events: [
            spent("10:00:20", "first", 1000, 100),
            ask("10:01:10", "Check the valve"),
            spent("10:01:30", "second", 2000, 200),
          ],
        },
      ]);
      yield* hub.usageCounter.countStale;

      const { prompts } = yield* hub.reader.client("Timeline", { session, order: "time" });
      assert.match(prompts, [
        { duration: 20_000, tokens: tokensOf(1000, 100) },
        { duration: 30_000, tokens: tokensOf(2000, 200) },
      ]);
    }),
  ),
);

test(
  "a timeline names the costliest five sessions a prompt started, and counts them all",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const [parent] = yield* hub.record([
        { at: time("10:00:00"), events: [ask("10:00:00", "Check every pump")] },
      ]);

      const helpers = yield* hub.record(
        Array.makeBy(7, (index) => ({
          at: time("10:00:01"),
          parent,
          events: [tokenMeter()("10:00:05", `pump-${index}`, 100 * (index + 1), 10)],
        })),
      );

      yield* hub.usageCounter.countStale;

      const { prompts } = yield* hub.reader.client("Timeline", { session: parent, order: "cost" });

      assert.equal(prompts[0]?.startedCount, 7);
      assert.deepEqual(
        prompts[0]?.started.map(({ session }) => session),
        helpers.toReversed().slice(0, 5),
      );
    }),
  ),
);

test(
  "a timeline lists a subagent that hasn't replied yet, under the prompt that started it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const spent = tokenMeter();

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            ask("10:00:00", "Check the pump"),
            spent("10:00:10", "first", 1000, 100),
            ask("10:01:00", "And the seal"),
            spent("10:01:10", "second", 500, 50),
          ],
        },
      ]);

      const [helper] = yield* hub.record([
        { at: time("10:00:05"), parent, events: [ask("10:00:05", "Check the valve")] },
      ]);

      yield* hub.usageCounter.countStale;

      assert.match(yield* hub.reader.client("Timeline", { session: parent, order: "time" }), {
        total: { complete: true },
        prompts: [
          {
            tokens: tokensOf(1000, 100),
            complete: true,
            startedCount: 1,
            started: [{ session: helper, startedAt: time("10:00:05"), tokens: null }],
          },
          { startedCount: 0, started: [] },
        ],
      });
    }),
  ),
);

test(
  "a Grok Build timeline has a total that isn't called complete, because no prompt has figures",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const events = recorded["grok-build"].slice(1);

      const withoutReplies = events.flatMap(({ response, ...event }) => {
        if (event.kind === "assistant" || event.kind === "call") {
          return [];
        }

        return response ? { ...event, response: { ...response, message: "run-2" } } : event;
      });

      const sessions = yield* hub.record([
        { tool: "grok-build", events },
        { tool: "grok-build", events: withoutReplies },
      ]);

      yield* hub.usageCounter.countStale;

      for (const session of sessions) {
        const { total, prompts } = yield* hub.reader.client("Timeline", { session, order: "cost" });

        assert.close(total.cost ?? 0, 0.00036, 1e-10);
        assert(total.tokens && !total.complete);
        assert.match(prompts, [{ tokens: null, cost: null, complete: false }]);
      }
    }),
  ),
);

test(
  "a subagent that repeats an earlier report hasn't reported its later work",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const spent = tokenMeter()("10:00:10", "helper", 500, 50);

      const [parent] = yield* hub.record([
        {
          at: time("10:00:00"),
          events: [
            ask("10:00:00", "Check the pump"),
            tokenMeter()("10:00:05", "parent", 1000, 100),
          ],
        },
      ]);

      const [helper] = yield* hub.record([
        {
          at: time("10:00:06"),
          parent,
          events: [
            ask("10:00:06", "Check the valve"),
            spent,
            ask("10:00:20", "And the seal"),
            { ...spent, at: time("10:00:21") },
            say("10:00:22", "It leaks."),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const incomplete = { tokens: tokensOf(1500, 150), complete: false };
      assert.match(yield* hub.reader.client("Timeline", { session: parent, order: "time" }), {
        total: incomplete,
        prompts: [{ ...incomplete, started: [{ session: helper, complete: false }] }],
      });
    }),
  ),
);

test(
  "a subagent's copied reports don't cover its own unreported work",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;
      const spent = tokenMeter()("10:00:09", "first", 1000, 100);
      const events = [ask("10:00:00", "Fix the pump"), say("10:00:08", "Looking."), spent];
      const [parent] = yield* hub.record([{ at: time("10:00:00"), events }]);

      const [helper] = yield* hub.record([
        {
          at: time("10:00:10"),
          parent,
          events: [
            ...events.map((event) => ({ ...event, at: time("10:00:10") })),
            { kind: "developer", at: time("10:00:10"), body: "You are a helper." },
            say("10:00:20", "The seal leaks."),
          ],
        },
      ]);

      yield* hub.usageCounter.countStale;

      const incomplete = { tokens: tokensOf(1000, 100), complete: false };
      assert.match(yield* hub.reader.client("Timeline", { session: parent, order: "time" }), {
        total: incomplete,
        prompts: [{ ...incomplete, started: [{ session: helper, tokens: null, complete: false }] }],
      });
    }),
  ),
);

test(
  "a timeline can rank by tokens or duration, with unknown figures last",
  liveEffect(() =>
    Effect.gen(function* () {
      const spent = tokenMeter();

      const { client, session } = yield* openRecording([
        ask("10:00:00", "Unanswered"),
        ask("10:01:00", "Quick, with a long answer"),
        spent("10:01:05", "first", 1000, 1000),
        ask("10:02:00", "Slow and small"),
        spent("10:04:00", "second", 100, 10),
        ask("10:05:00", "Reads a lot"),
        spent("10:05:30", "third", 5000, 10),
      ]);

      const ranked = (order: HistoryRead["Timeline"]["order"]) =>
        client("Timeline", { session, order }).pipe(
          Effect.map(({ prompts }) => prompts.map(({ ordinal }) => ordinal)),
        );

      assert.deepEqual(yield* ranked("time"), [1, 2, 4, 6]);
      assert.deepEqual(yield* ranked("cost"), [2, 6, 4, 1]);
      assert.deepEqual(yield* ranked("tokens"), [6, 2, 4, 1]);
      assert.deepEqual(yield* ranked("duration"), [4, 6, 2, 1]);
    }),
  ),
);

test(
  "a timeline says a prompt is incomplete when it or a subagent worked without reporting usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* sessionLibrary;

      const spent = tokenMeter()("10:00:10", "first", 1000, 100);

      const events = [
        ask("10:00:00", "Check the pump"),
        spent,
        ask("10:01:00", "And the seal"),
        { ...spent, at: time("10:01:05") },
        say("10:01:10", "It leaks."),
      ];

      const [parent] = yield* hub.record([{ at: time("10:00:00"), events }]);

      const read = hub.reader.client("Timeline", { session: parent, order: "time" });

      yield* hub.usageCounter.countStale;
      assert.match(yield* read, {
        total: { tokens: tokensOf(1000, 100), complete: false },
        prompts: [
          { tokens: tokensOf(1000, 100), complete: true },
          { tokens: null, cost: null, complete: false },
        ],
      });

      const [helper] = yield* hub.record([
        { at: time("10:00:05"), parent, events: [say("10:00:08", "The valve is fine.")] },
      ]);

      yield* hub.usageCounter.countStale;
      assert.match((yield* read).prompts[0], {
        tokens: tokensOf(1000, 100),
        complete: false,
        started: [{ session: helper, tokens: null, complete: false }],
      });
      assert.match(yield* hub.reader.client("Timeline", { session: helper, order: "time" }), {
        total: { tokens: null, complete: false },
      });
    }),
  ),
);

test(
  "a prompt interrupted after an earlier report is repeated leaves the timeline complete",
  liveEffect(() =>
    Effect.gen(function* () {
      const meter = tokenMeter();
      const spent = meter("10:00:10", "first", 1000, 100);

      const { client, session } = yield* openRecording([
        ask("10:00:00", "Check the pump"),
        say("10:00:09", "It's dry."),
        spent,
        ask("10:01:00", "And the seal"),
        { ...spent, at: time("10:01:02") },
        ask("10:02:00", "Carry on"),
        say("10:02:05", "It leaks."),
        meter("10:02:06", "third", 1000, 100),
      ]);

      const { total, prompts } = yield* client("Timeline", { session, order: "time" });
      assert.equal(total.complete, true);
      assert.deepEqual(
        prompts.map(({ duration }) => duration),
        [10_000, null, 6000],
      );

      const totals = yield* client("PromptTotals", { session });
      const { sessions } = yield* client("Sessions", {});
      const worked = totals.reduce((sum, { ownDuration }) => sum + (ownDuration ?? 0), 0);
      assert.deepEqual(
        sessions.map((listed) => listed.worked),
        [worked],
      );
    }),
  ),
);

test(
  "a session's working time adds up its prompts' own time, however its events arrive",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session, database, describer } = yield* openRecording([
        say("10:00:03", "Ready."),
        ask("10:01:00", "Which pump?"),
        call("10:01:05", "one", "ls pond"),
        result("10:01:20", "one"),
        say("10:01:30", "The blue one."),
        ask("11:00:00", "And the valve?"),
        ask("12:00:00", "Hello?"),
        say("12:00:10", "The red one."),
        { ...say("12:00:20", "Anything else?"), at: null },
      ]);

      const worked = client("Sessions", {}).pipe(
        Effect.map(({ sessions }) => sessions.map((listed) => listed.worked)),
      );

      const totals = yield* client("PromptTotals", { session });
      const seconds = [3, 30, 0, 10].map((length) => length * 1000);

      assert.deepEqual(
        totals.map(({ ownDuration }) => ownDuration),
        seconds,
      );
      assert.deepEqual(yield* worked, [43_000]);

      const arrive = (events: number) =>
        SqlClient.SqlClient.use((sql) => sql`update history_sessions set events=${events}`).pipe(
          Effect.andThen(describer.describeUnread),
          Effect.provide(database),
        );

      yield* SqlClient.SqlClient.use(
        (sql) => sql`update history_sessions set events=0,read_events=0`,
      ).pipe(Effect.provide(database));

      for (const [events, expected] of [
        [1, 0],
        [2, 3000],
        [4, 8000],
        [5, 23_000],
        [6, 33_000],
        [7, 33_000],
        [9, 43_000],
        [10, 43_000],
      ] as const) {
        yield* arrive(events);
        assert.deepEqual(yield* worked, [expected], `after ${events} events`);
      }
    }),
  ),
);

for (const output of [1, 50]) {
  test(
    `a parent progress report of ${output} tokens leaves the subagent's work under its original prompt`,
    liveEffect(() =>
      Effect.gen(function* () {
        const hub = yield* sessionLibrary;

        const [parent] = yield* hub.record([
          {
            tool: "claude-code",
            at: time("10:00:00"),
            events: [
              ask("10:00:00", "Fix the pump"),
              block("10:00:09", "first", 100),
              { ...block("10:00:29", "helper", output), background: true },
              ask("10:00:30", "Fix the valve"),
              block("10:00:32", "second", 10),
            ],
          },
        ]);

        yield* hub.record([
          {
            tool: "claude-code",
            at: time("10:00:20"),
            parent,
            events: [
              ask("10:00:20", "Check the seal"),
              say("10:00:40", "Sealed."),
              block("10:00:40", "helper", 50),
            ],
          },
        ]);

        yield* hub.usageCounter.countStale;
        assert.match(yield* hub.reader.client("Timeline", { session: parent, order: "time" }), {
          total: { tokens: { input: 300, output: 160 } },
          prompts: [
            { tokens: { input: 200, output: 150 } },
            { tokens: { input: 100, output: 10 } },
          ],
        });
      }),
    ),
  );
}
