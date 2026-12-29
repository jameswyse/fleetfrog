import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { operations } from "@fleetfrog/client-tools/operations";
import { PromptSteps, type SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "../history/testSessions.ts";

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

test(
  "a prompt includes only its machine's readings during the run, with separate permission for clients",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, reader, owner, rpc, machineId, sql } = yield* sessionLibrary;

      const events = [
        { kind: "user", at: time("01:00"), body: "Find the leak." },
        say("04:00", "It is at the seal."),
        { kind: "user", at: time("06:00"), body: "Which one?" },
        say("07:00", "The blue one."),
        { kind: "user", at: time("08:00"), body: "Check the pressure." },
        call("09:00", "gauge", "shell", "read-gauge"),
      ];

      const [session, elsewhere] = yield* record([{ machine: machineId, events }, { events }]);
      assert(elsewhere);
      yield* sql`insert into machine_readings(machine_id,at,cpu,memory,gpu,disks_json) values
      (${machineId},${time("00:59")},1,1,null,'{}'),
      (${machineId},${time("01:00")},0.25,null,0,'{}'),
      (${machineId},${time("02:00")},0.75,0.5,null,'{}'),
      (${machineId},${time("03:00")},null,null,0.75,'{}'),
      (${machineId},${time("04:00")},null,0.75,null,'{}'),
      (${machineId},${time("04:01")},1,1,null,'{}'),
      (${machineId},${time("08:30")},0.5,null,null,'{}'),
      (${machineId},${time("09:01")},1,1,null,'{}')`;
      const read = (at: number) => reader.client("PromptSteps", { session, at });
      assert(!("machineUsage" in (yield* read(1))));

      const expected = {
        machineId,
        cpu: { average: 0.5, peak: 0.75, readings: 2 },
        memory: { average: 0.625, peak: 0.75, readings: 2 },
        gpu: { average: 0.375, peak: 0.75, readings: 2 },
        samples: [
          { offsetMs: 0, cpu: 0.25, memory: null, gpu: 0 },
          { offsetMs: 60000, cpu: 0.75, memory: 0.5, gpu: null },
          { offsetMs: 120000, cpu: null, memory: null, gpu: 0.75 },
          { offsetMs: 180000, cpu: null, memory: 0.75, gpu: null },
        ],
      } as const;

      const page = yield* rpc(owner, { _tag: "PromptSteps", session, at: 1 });
      assert.match(page.value, { machineUsage: expected });

      const grant = (revision: number, fleetActions: boolean) =>
        rpc(owner, {
          _tag: "Update",
          id: reader.id,
          revision,
          historyRead: true,
          projects: "all",
          label: "Planner",
          fleetActions,
        });

      assert.equal((yield* grant(2, true)).outcome, "Success");
      assert.deepEqual((yield* read(1)).machineUsage, expected);
      assert(!("machineUsage" in (yield* read(3))));
      const running = yield* read(5);
      assert.equal(running.runs[0].end, 60000);
      assert.deepEqual(running.machineUsage?.cpu, { average: 0.5, peak: 0.5, readings: 1 });
      assert(
        !("machineUsage" in (yield* reader.client("PromptSteps", { session: elsewhere, at: 1 }))),
      );
      const timeline = operations.find(({ name }) => name === "sessions-timeline");
      assert(timeline);
      const connection = Effect.succeed({ client: reader.client, origin: "https://hub.test" });
      const ask = timeline.run({ session, prompt: 1 }, connection);
      assert.match((yield* ask).value, { prompt: { machineUsage: expected } });
      assert.equal((yield* grant(3, false)).outcome, "Success");
      assert(!("machineUsage" in (yield* read(1))));
    }),
  ),
);

test(
  "a long prompt keeps peaks and bounds the chart without filling gaps or inventing memory readings",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, owner, rpc, machineId, sql } = yield* sessionLibrary;

      const [session] = yield* record([
        {
          machine: machineId,
          events: [
            { kind: "user", at: time("00:00"), body: "Review the water mains." },
            { kind: "assistant", at: "2026-09-01T12:00:00.000Z", body: "Checked." },
          ],
        },
      ]);

      yield* sql`insert into machine_readings(machine_id,at,cpu,disks_json)
      select ${machineId},${time("00:00")}::timestamptz + n * interval '1 second',
        case when n=0 then 1 else 0 end,'{}' from generate_series(0,5999)n`;
      const page = yield* rpc(owner, { _tag: "PromptSteps", session, at: 1 });
      const { machineUsage } = yield* Schema.decodeUnknownEffect(PromptSteps)(page.value);
      assert(machineUsage);
      assert.deepEqual(machineUsage.cpu, { average: 0.0002, peak: 1, readings: 6000 });
      assert.equal(machineUsage.memory, null);
      assert.equal(machineUsage.samples.length, 50);
      assert(machineUsage.samples.every(({ offsetMs }) => offsetMs < 100 * 60000));
    }),
  ),
);
