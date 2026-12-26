import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { operations } from "@fleetfrog/client-tools/operations";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "../history/testSessions.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const time = (clock: string) => `2026-09-01T10:${clock}.000Z`;
const say = (at: string, body: string) => ({ kind: "assistant", at: time(at), body });
const result = (at: string, call: string) => ({ kind: "result", at: time(at), call, body: "done" });

const call = (at: string, id: string, name: string, command: string) => ({
  kind: "call",
  at: time(at),
  call: id,
  name,
  body: JSON.stringify({ command }),
});

const encodeAnswer = Schema.decodeUnknownSync(Schema.Struct({ prompt: Schema.Unknown }));

test(
  "one prompt's steps come longest first, with its time split between the model, tools, subagents and the person",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader } = yield* sessionLibrary;

      const [session] = yield* record([
        {
          at: time("00:00"),
          tool: "claude-code",
          events: [
            { kind: "user", at: time("00:00"), body: "Mend the pump." },
            say("00:10", "I'll look."),
            call("00:10", "one", "Bash", "pnpm test"),
            result("00:40", "one"),
            call("00:45", "two", "AskUserQuestion", "Which pump?"),
            result("01:45", "two"),
            call("01:50", "three", "Agent", "Find the valve"),
            result("02:50", "three"),
            say("03:00", "Mended."),
          ],
        },
      ]);

      const [helper] = yield* record([
        {
          at: time("01:52"),
          tool: "claude-code",
          parent: session,
          events: [
            { kind: "user", at: time("01:52"), body: "Find the valve" },
            call("01:55", "four", "Grep", "valve"),
            result("02:25", "four"),
            call("02:25", "five", "AskUserQuestion", "This valve?"),
            result("02:45", "five"),
            say("02:48", "Behind the pump."),
          ],
        },
      ]);

      const [untimed] = yield* record([
        {
          at: time("05:00"),
          tool: "claude-code",
          events: [
            { kind: "user", at: time("05:00"), body: "Drain it." },
            say("05:00", "Drained."),
          ],
        },
      ]);

      const timeline = operations.find(({ name }) => name === "sessions-timeline");
      assert(timeline);

      const connection = Effect.succeed({ client: reader.client, origin: "https://hub.test" });

      const ask = (input: {
        readonly order?: "time";
        readonly limit: number;
        readonly after?: number;
      }) =>
        Effect.map(
          timeline.run({ session, prompt: 1, ...input }, connection),
          ({ value }) => encodeAnswer(value).prompt,
        );

      assert.match(yield* ask({ limit: 2 }), {
        startedAt: time("00:00"),
        durationMs: 180_000,
        time: {
          modelMs: 30_000,
          toolsMs: 30_000,
          subagentsMs: 40_000,
          personMs: 80_000,
          otherMs: 0,
        },
        runs: [
          { session, parent: null, steps: 7 },
          { session: helper, parent: session, startMs: 112_000, steps: 5 },
        ],
        steps: [
          { kind: "tool", name: "AskUserQuestion", durationMs: 60_000 },
          { kind: "tool", name: "Agent", summary: "Find the valve", durationMs: 60_000 },
        ],
        after: 2,
        link: `https://hub.test/sessions/${session}?view=timeline&at=1`,
      });

      assert.match(yield* ask({ order: "time", limit: 2 }), {
        steps: [
          { kind: "reply", summary: "I'll look.", startMs: 0, durationMs: 10_000 },
          { kind: "tool", name: "Bash", summary: "pnpm test", startMs: 10_000, durationMs: 30_000 },
        ],
      });

      assert.match(yield* ask({ order: "time", after: 6, limit: 10 }), {
        steps: [
          { session: helper, startMs: 112_000 },
          { session: helper, startMs: 115_000 },
          { session: helper, startMs: 145_000, kind: "reply" },
          { session: helper, startMs: 145_000, kind: "tool" },
          { session: helper, startMs: 165_000 },
          { startMs: 170_000 },
        ],
        after: null,
      });

      const { value: listed } = yield* timeline.run({ session }, connection);
      assert.match(listed, { prompts: [{ ordinal: 1, text: "Mend the pump." }] });

      const { value: drained } = yield* timeline.run({ session: untimed, prompt: 1 }, connection);
      assert.match(drained, {
        prompt: { durationMs: null, time: null, runs: [{ durationMs: null }] },
      });

      const failure = yield* Effect.flip(timeline.run({ session, prompt: 4 }, connection));
      assert.match(failure, { _tag: "Invalid", problems: [{ argument: "prompt" }] });
    }),
  ),
);

test(
  "a prompt's cost is given once, and each run has only its own",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, usageCounter } = yield* sessionLibrary;

      const spent = (at: string, output: number) => ({
        kind: "usage",
        at: time(at),
        model: "claude-opus-5-6",
        request: `request-${output}`,
        claude: {
          message: `message-${output}`,
          uncached: 0,
          cached: 0,
          cacheWrite: 0,
          output,
          reasoning: null,
        },
        last: null,
        total: null,
      });

      const work = (from: string, until: string, output: number, parent?: typeof SessionId.Type) =>
        record([
          {
            at: time(from),
            tool: "claude-code",
            ...(parent && { parent }),
            events: [
              { kind: "user", at: time(from), body: "Drain the pond." },
              say(until, "Drained."),
              spent(until, output),
            ],
          },
        ]);

      const [main] = yield* work("00:00", "03:00", 1_000_000);
      const [child] = yield* work("01:00", "02:30", 500_000, main);
      const [grandchild] = yield* work("01:30", "02:00", 50_000, child);
      yield* usageCounter.countStale;

      const timeline = operations.find(({ name }) => name === "sessions-timeline");
      assert(timeline);

      const { value } = yield* timeline.run(
        { session: main, prompt: 1 },
        Effect.succeed({ client: reader.client, origin: "https://hub.test" }),
      );

      assert.match(value, {
        prompt: {
          cost: { known: 31, complete: true },
          runs: [
            { session: main, parent: null, cost: { known: 20, complete: true } },
            { session: child, parent: main, cost: { known: 10, complete: true } },
            { session: grandchild, parent: child, cost: { known: 1, complete: true } },
          ],
        },
      });
    }),
  ),
);
