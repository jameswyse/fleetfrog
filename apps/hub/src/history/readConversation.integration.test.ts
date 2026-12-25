import { Array, Effect, Struct } from "effect";
import { assert, test } from "ubqtest";

import { ExecutorCallId } from "@fleetfrog/protocol/domain/history";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { counts } from "./testHistory.ts";
import { helper, sessionLibrary } from "./testSessions.ts";

import type { Schema } from "effect";

const instructions = {
  kind: "user",
  body: "# AGENTS.md instructions for /pond\n\n<INSTRUCTIONS>\nUse pnpm.\n</INSTRUCTIONS>",
};

const environment = {
  kind: "user",
  body: "<environment_context>\n<cwd>/pond</cwd>\n</environment_context>\n",
};

const usage = { kind: "usage", request: "one", last: counts, total: counts };
const request = (call: string, body = "{}") => ({ kind: "call", call, name: "shell", body });
const result = (call: string, body = "done") => ({ kind: "result", call, body });

const openRecording = Effect.fnUntraced(function* (events: readonly Schema.JsonObject[]) {
  const hub = yield* sessionLibrary;
  const [session] = yield* hub.record([{ at: "2026-09-01T00:00:00Z", events }]);

  return { ...hub, session, client: hub.reader.client };
});

test(
  "an outline lists real prompts and dates the last event with a valid time",
  liveEffect(() =>
    Effect.gen(function* () {
      const question = "Which pump? " + "x".repeat(200);
      const shortened = "Which pump?…";

      const { client, session, project } = yield* openRecording([
        instructions,
        environment,
        { kind: "developer", body: "Be brief." },
        { kind: "user", body: question },
        { kind: "assistant", body: "The blue one.", at: "2026-09-01T00:05:00Z" },
        { kind: "user", body: environment.body + "Thanks" },
        { ...usage, at: "yesterday" },
      ]);

      const outline = yield* client("Outline", { session });

      assert.match(outline, {
        session: {
          project,
          folder: "/pond",
          startedAt: "2026-09-01T00:00:00.000Z",
          activeAt: "2026-09-01T00:05:00.000Z",
          title: shortened,
          reply: "The blue one.",
          repository: "remote:example.test/pond",
          subagent: null,
          startedBy: null,
          started: 0,
        },
        subagents: 0,
        tokens: { known: 60, complete: true },
      });
      assert.deepEqual(outline.prompts, [
        { ordinal: 4, at: null, fromAgent: false, text: shortened },
        { ordinal: 6, at: null, fromAgent: false, text: "Thanks" },
      ]);
    }),
  ),
);

test(
  "an outline says when some token usage couldn't be counted",
  testEffect(() =>
    Effect.gen(function* () {
      const priced = { ...usage, model: "gpt-6.2-sol", at: "2026-09-01T00:01:00Z" };
      const unknown = { ...priced, request: null, total: null };
      const { client, session, usageCounter } = yield* openRecording([priced, unknown]);

      assert.match(yield* client("Outline", { session }), { counted: false });
      yield* usageCounter.countStale;

      assert.match(yield* client("Outline", { session }), {
        tokens: { known: 60, complete: false },
        counted: true,
        cost: { complete: false },
      });
    }),
  ),
);

test(
  "an outline without prompts or usage has no title or token total",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([instructions]);

      assert.match(yield* client("Outline", { session }), {
        session: { title: null },
        tokens: null,
        prompts: [],
      });
    }),
  ),
);

const family = Effect.gen(function* () {
  const hub = yield* sessionLibrary;

  const [parent] = yield* hub.record([
    { at: "2026-09-01T00:00:00Z", events: [{ kind: "user", body: "Fill the pond" }] },
  ]);

  const [late, early, hidden] = yield* hub.record([
    { at: "2026-09-03T00:00:00Z", parent, events: [{ kind: "user", body: "Test the pump" }] },
    { at: "2026-09-02T00:00:00Z", parent },
    { at: "2026-09-01T12:00:00Z", parent, project: hub.otherProject },
  ]);

  assert(late && early && hidden);

  return { ...hub, client: hub.reader.client, parent, late, early, hidden };
});

test(
  "an outline counts the subagents the reader can see, and the list opens them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, parent, late, early, hidden, limitReader, project } = yield* family;

      const outline = client("Outline", { session: parent });
      const { session: excluded } = yield* client("Outline", { session: hidden });

      const ids = client("Sessions", { startedBy: parent }).pipe(
        Effect.map(({ sessions }) => sessions.map(({ session }) => session)),
      );

      const all = yield* outline;
      assert.match(all, { session: { started: 3 }, subagents: 3 });
      assert.deepEqual(yield* ids, [late, early, hidden]);
      yield* limitReader([project]);
      const limited = yield* outline;
      assert.match(limited, { session: { started: 2 }, subagents: 2 });
      assert.greaterThan(excluded.events, 0);
      assert.equal(limited.eventsWithSubagents, all.eventsWithSubagents - excluded.events);
      assert.deepEqual(yield* ids, [late, early]);
    }),
  ),
);

test(
  "a subagent names its parent only to a reader who can open it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, parent, hidden, limitReader, otherProject } = yield* family;

      const parents = Effect.gen(function* () {
        const { session } = yield* client("Outline", { session: hidden });
        const { sessions } = yield* client("Sessions", { projects: [otherProject] });

        return Array.map([session, ...sessions], Struct.pick(["subagent", "startedBy"]));
      });

      assert.deepEqual(yield* parents, [
        {
          subagent: helper,
          startedBy: { kind: "subagent", session: parent, title: "Fill the pond" },
        },
        {
          subagent: helper,
          startedBy: { kind: "subagent", session: parent, title: "Fill the pond" },
        },
      ]);
      yield* limitReader([otherProject]);
      assert.deepEqual(yield* parents, [
        { subagent: helper, startedBy: { kind: "subagent", session: null, title: null } },
        { subagent: helper, startedBy: { kind: "subagent", session: null, title: null } },
      ]);
    }),
  ),
);

test(
  "a conversation pairs calls with their results and leaves out events without content",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, session } = yield* openRecording([
        instructions,
        { kind: "context", body: "/pond" },
        { kind: "developer", body: "Be brief." },
        { kind: "user", body: "Which pump?", model: "swift", at: "2026-09-01T00:01:00Z" },
        { kind: "gap" },
        { kind: "notice" },
        request("one"),
        request("two"),
        result("two"),
        usage,
        result("one"),
        request("lost"),
        request("twice"),
        result("twice"),
        result("twice"),
        result("orphan"),
      ]);

      const call = { kind: "call", name: "shell", summary: "{}", failure: null } as const;
      const page = yield* client("Conversation", { session, from: 0 });

      assert.deepEqual(page, {
        entries: [
          { ordinal: 1, kind: "setup" },
          { ordinal: 3, kind: "setup" },
          {
            ordinal: 4,
            kind: "user",
            at: "2026-09-01T00:01:00.000Z",
            model: "swift",
            text: "Which pump?",
            length: 11,
          },
          { ordinal: 7, ...call, result: 11 },
          { ordinal: 8, ...call, result: 9 },
          { ordinal: 9, kind: "result" },
          { ordinal: 11, kind: "result" },
          { ordinal: 12, ...call, result: null },
          { ordinal: 13, ...call, result: null },
          { ordinal: 14, kind: "result" },
          { ordinal: 15, kind: "result" },
          { ordinal: 16, kind: "result" },
        ],
        next: null,
      });
    }),
  ),
);

test(
  "a call's summary is one line drawn from its most telling argument",
  liveEffect(() =>
    Effect.gen(function* () {
      const expected = [
        ['{"description":"Run tests","command":"pnpm   test\\n  --watch"}', "pnpm test --watch"],
        ['{"cmd":["bash","-lc","ls"]}', "bash -lc ls"],
        ['{"content":"x","file_path":"/pond/pump.ts"}', "/pond/pump.ts"],
        ['{"path":"/pond","pattern":"valve"}', "valve"],
        ['{"query":" ","url":"https://example.test"}', "https://example.test"],
        ['{"depth":2}', '{"depth":2}'],
        ["*** Begin Patch\n*** Update File: pump.ts", "*** Begin Patch *** Update File: pump.ts"],
        ["[1]", "[1]"],
        [JSON.stringify({ command: "y".repeat(200) }), "y".repeat(160)],
      ] as const;

      const { client, session } = yield* openRecording(
        expected.map(([body], index) => request(`call-${index}`, body)),
      );

      const { entries } = yield* client("Conversation", { session, from: 0 });

      assert.deepEqual(
        entries.map((entry) => "summary" in entry && entry.summary),
        expected.map(([, summary]) => summary),
      );
    }),
  ),
);

const patchOf = (...lines: readonly string[]) =>
  ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test(
  "a patch's summary names the first file it changes and counts the others",
  liveEffect(() =>
    Effect.gen(function* () {
      const update = ["*** Update File: src/pump house.ts", "@@", "-lift(40);", "+lift(60);"];
      const several = [...update, "*** Add File: valve.ts", "+open();", "*** Delete File: tap.ts"];
      const mentions = [...update, "+*** Add File: valve.ts", " *** Delete File: tap.ts"];
      const again = [...update, "*** Update File: src/pump house.ts", "@@", "+rest();"];

      const expected = [
        ["apply_patch", patchOf(...update), "src/pump house.ts"],
        ["apply_patch", patchOf(...several), "src/pump house.ts and 2 more"],
        [
          "apply_patch",
          patchOf(...several).replaceAll("\n", "\r\n"),
          "src/pump house.ts and 2 more",
        ],
        ["apply_patch", patchOf(...mentions), "src/pump house.ts"],
        ["apply_patch", patchOf(...again), "src/pump house.ts"],
        [
          "apply_patch",
          JSON.stringify({ patchText: patchOf(...several) }),
          "src/pump house.ts and 2 more",
        ],
        ["functions.apply_patch", patchOf(...update), "src/pump house.ts"],
        ["ApplyPatch", patchOf(...update), "src/pump house.ts"],
        [
          "apply_patch",
          patchOf(`*** Add File: ${"p".repeat(200)}`, "*** Add File: b"),
          `${"p".repeat(148)}… and 1 more`,
        ],
        ["apply_patch", "not a patch", "not a patch"],
        [
          "Write",
          JSON.stringify({ file_path: "pump.patch", content: patchOf(...several) }),
          "pump.patch",
        ],
      ] as const;

      const { client, session } = yield* openRecording(
        expected.map(([name, body], index) => ({ ...request(`call-${index}`, body), name })),
      );

      const { entries } = yield* client("Conversation", { session, from: 0 });

      assert.deepEqual(
        entries.map((entry) => "summary" in entry && entry.summary),
        expected.map(([, , summary]) => summary),
      );
    }),
  ),
);

for (const [name, length, pages] of [
  ["200 entries", 5, 3],
  ["about a megabyte of messages", 10_000, 4],
] as const) {
  test(
    `a conversation page stops after ${name} and the next continues from there`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { client, session } = yield* openRecording(
          Array.makeBy(450, () => ({ kind: "assistant", body: "p".repeat(length) })),
        );

        const ordinals: number[] = [];
        let from: number | null = 0;
        let read = 0;

        while (from !== null) {
          const page: Effect.Success<ReturnType<typeof client<"Conversation">>> = yield* client(
            "Conversation",
            { session, from },
          );

          assert.lessThanOrEqual(page.entries.length, 200);
          assert.match(page.entries[0], { text: "p".repeat(Math.min(length, 8192)), length });
          ordinals.push(...page.entries.map(({ ordinal }) => ordinal));
          from = page.next;
          read++;
        }

        assert.equal(read, pages);
        assert.deepEqual(
          ordinals,
          Array.makeBy(450, (index) => index + 1),
        );
      }),
    ),
  );
}

test(
  "an event's windows join up to its whole body",
  liveEffect(() =>
    Effect.gen(function* () {
      const body = "🌏".repeat(8192) + "x".repeat(8192) + "end";
      const { client, session } = yield* openRecording([{ kind: "assistant", body }, usage]);

      const windows = yield* Effect.forEach([0, 8192, 16_384, 20_000], (offset) =>
        client("Event", { session, ordinal: 1, offset }),
      );

      assert.deepEqual(
        windows.map((window) => window.body),
        ["🌏".repeat(8192), "x".repeat(8192), "end", ""],
      );
      assert.match(windows[0], { kind: "assistant", length: 16_387 });
      assert.equal(
        (yield* client("Event", { session, ordinal: 1, offset: 0, size: 20_000 })).body,
        body,
      );
      assert.match(yield* client("Event", { session, ordinal: 2, offset: 0 }), {
        kind: "usage",
        body: "",
        length: 0,
      });
      assert.equal(
        (yield* Effect.flip(client("Event", { session, ordinal: 3, offset: 0 })))._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "an event's window names the Executor calls found in the whole result",
  liveEffect(() =>
    Effect.gen(function* () {
      const reference = ExecutorCallId.make("call_0123456789abcd");

      const body = JSON.stringify({
        status: "completed",
        execution: {
          ok: true,
          value: "v".repeat(9000),
          toolCalls: [{ name: "send", outcome: "failure", reference }],
        },
        unavailableApps: [],
      });

      const { client, session } = yield* openRecording([request("one"), result("one", body)]);
      const event = yield* client("Event", { session, ordinal: 2, offset: 0 });

      assert.notContains(event.body, reference);
      assert.deepEqual(event.executorCalls, [reference]);
    }),
  ),
);
