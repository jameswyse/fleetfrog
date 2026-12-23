import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { folder, setup, common, line, header, call, correction } from "./testHistory.ts";

test(
  "Executor Activity references stay with the result across session windows",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const first = "call_0123456789abcd";
      const second = "call_efghjkmnpqrstv";
      const other = "call_0123456789wxyz";
      const failure = { name: "pond.level", outcome: "failure", reference: first };

      const result = JSON.stringify({
        execution: {
          ok: true,
          value: { reference: other, text: "x".repeat(8200) },
          toolCalls: [
            { ...failure, outcome: "success", reference: other },
            failure,
            { ...failure, reference: "call_0123456789abci" },
            { ...failure, outcome: "interrupted", reference: second },
            failure,
          ],
        },
        status: "completed",
        unavailableApps: [],
      });

      const body = "Wall time: 0.0044 seconds\nOutput:\n" + result + "\n[omitted]\n[omitted]";
      const output = line({ ...common, kind: "result", call: "pond", body });

      const pieces = [
        header,
        line({ ...common, kind: "call", call: "pond", name: "pond", body: "level" }),
        output.slice(0, 4000),
        output.slice(4000, 8000),
        output.slice(8000),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        pieces,
        target: pieces.length,
      });

      assert.equal(saved._tag, "Position");

      const read = { session: key.session };
      const page = yield* reader.client("Session", read);
      assert.match(page.events[2], {
        counterpart: 1,
        executorCalls: [first, second],
        event: { body },
      });

      const start = yield* reader.client("Session", {
        ...read,
        window: { ordinal: 2, offset: 0 },
      });

      assert.match(start.events[2], {
        executorCalls: [first, second],
        event: { body: body.slice(0, 8192) },
      });
      assert.notContains(JSON.stringify(start), "x".repeat(8192));
      const hit = (yield* reader.client("Search", { text: second })).hits[0];
      assert(hit && hit.offset > 8192);

      const tail = yield* reader.client("Session", {
        ...read,
        from: hit.ordinal,
        window: { ordinal: hit.ordinal, offset: hit.offset },
      });

      assert.match(tail.events, [
        { counterpart: 1, executorCalls: [first, second], event: { body: body.slice(hit.offset) } },
      ]);
    }),
  ),
);

test(
  "only completed Executor results identify calls, even when the request is missing",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;
      const reference = "call_0123456789abcd";

      const execution = {
        ok: false,
        error: {
          kind: "ToolFailure",
          message: "Level unavailable",
          callLog: { reference, note: "Check Activity" },
          response: { reference: "a".repeat(32) },
        },
        toolCalls: [],
      };

      const complete = { status: "completed", execution, unavailableApps: [] };
      const text = JSON.stringify(complete);

      const output = (body: string) =>
        line({ ...common, kind: "result", call: randomUUID(), body });

      const pieces = [
        header,
        output(text),
        line({ ...common, kind: "assistant", body: text }),
        output(JSON.stringify({ ...complete, status: "approval-required" })),
        output(text + "\n" + text),
        output(text.slice(0, -1)),
        output("Exit code: 0\nWall time: 0.1000 seconds\nOutput:\n" + text),
        output(text + "\n[redacted]"),
        output(
          JSON.stringify({
            ...complete,
            execution: { ...execution, error: { callLog: execution.error.callLog } },
          }),
        ),
        output(
          JSON.stringify({
            ...complete,
            execution: { ...execution, error: { ...execution.error, callLog: { reference } } },
          }),
        ),
        output(
          JSON.stringify({
            ...complete,
            execution: {
              ok: true,
              toolCalls: [{ name: "pond.level", outcome: "failure", reference }],
            },
          }),
        ),
        output("[redacted]"),
        output(
          JSON.stringify({ ...complete, execution: { ok: true, value: complete, toolCalls: [] } }),
        ),
      ];

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        pieces,
        target: pieces.length,
      });

      assert.equal(saved._tag, "Position");

      const page = yield* reader.client("Session", {
        session: key.session,
        window: { ordinal: 0, offset: 0 },
      });

      assert.match(page.events[1], { counterpart: "missing", executorCalls: [reference] });
      assert.deepEqual(
        page.events.filter((entry) => "executorCalls" in entry).map((entry) => entry.ordinal),
        [1],
      );
    }),
  ),
);

const parallelCalls = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position } = hub;
  const result = (id: string) => line({ ...common, kind: "result", call: id, body: "Failed" });
  const other = line({ ...common, kind: "call", call: "two", name: "list", body: "src" });

  const copied = yield* history.append(machineId, {
    ...key,
    session: randomUUID(),
    position,
    target: 3,
    pieces: [header, call, result("one")],
  });

  assert.equal(copied._tag, "Position");

  const pieces = [
    header,
    call,
    other,
    result("two"),
    ...Array.from({ length: 20 }, () => correction),
    result("one"),
  ];

  const saved = yield* history.append(machineId, {
    ...key,
    position,
    target: pieces.length,
    pieces,
  });

  assert(saved._tag === "Position");
  const read = { session: key.session };
  const start = { ...read, window: { ordinal: 1, offset: 0 } };

  return { ...hub, result, other, saved, read, start };
});

test(
  "parallel calls stay paired across session pages",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, read, start } = yield* parallelCalls;

      const first = yield* reader.client("Session", start);
      assert.equal(first.events[0]?.counterpart, undefined);
      assert.equal(first.events[1]?.counterpart, 24);
      assert.equal(first.events[2]?.counterpart, 3);
      assert.equal(first.events[3]?.counterpart, 2);

      const tail = yield* reader.client("Session", { ...read, from: 24 });
      assert.match(tail.events, [{ ordinal: 24, counterpart: 1 }]);
    }),
  ),
);

test(
  "reusing a call ID makes its earlier matches ambiguous",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, result, other, saved, start } = yield* parallelCalls;

      const appended = yield* history.append(machineId, {
        ...key,
        position: saved.position,
        target: 27,
        pieces: [result("one"), other],
      });

      assert.equal(appended._tag, "Position");
      const changed = yield* reader.client("Session", start);
      assert.equal(changed.events[1]?.counterpart, "ambiguous");
      assert.equal(changed.events[3]?.counterpart, "ambiguous");
    }),
  ),
);

test(
  "a result before its call or with no recorded call has no link",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, reader, key, position } = yield* setup;

      const saved = yield* history.append(machineId, {
        ...key,
        position,
        target: 6,
        pieces: [
          header,
          line({ ...common, kind: "result", call: "zero", body: "Output" }),
          line({ ...common, kind: "result", call: "one", body: "Failed" }),
          call,
          line({ ...common, kind: "result", call: "two", body: "First" }),
          line({ ...common, kind: "result", call: "two", body: "Second" }),
        ],
      });

      assert.equal(saved._tag, "Position");

      const page = yield* reader.client("Session", {
        session: key.session,
        window: { ordinal: 0, offset: 0 },
      });

      assert.equal(page.events[1]?.counterpart, "missing");
      assert.equal(page.events[2]?.counterpart, "ambiguous");
      assert.equal(page.events[3]?.counterpart, "ambiguous");
      assert.equal(page.events[4]?.counterpart, "ambiguous");
      assert.equal(page.events[5]?.counterpart, "ambiguous");
    }),
  ),
);

const setupMessages = Effect.gen(function* () {
  const { history, machineId, project, reader, key, position, describer } = yield* setup;
  const instructions = `# AGENTS.md instructions for ${folder}\n\n<INSTRUCTIONS>\nUse pnpm.\n</INSTRUCTIONS>`;
  const redacted = `# AGENTS.md instructions for ${folder}\n\n<INSTRUCTIONS>\n[redacted]`;
  const environment = `<environment_context>\n<cwd>${folder}</cwd>\n</environment_context>`;
  const question = "<environment_context> is in my history. Where does it come from?";

  for (const setupMessage of [
    instructions + "\n" + environment,
    instructions,
    environment,
    redacted,
  ]) {
    const saved = yield* history.append(machineId, {
      ...key,
      session: randomUUID(),
      position,
      target: 3,
      pieces: [
        header,
        line({ ...common, kind: "user", body: setupMessage }),
        line({ ...common, kind: "user", body: question }),
      ],
    });

    assert.equal(saved._tag, "Position");
  }

  yield* describer.describeUnread;

  return { reader, project };
});

test(
  "session previews skip Codex setup messages",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project } = yield* setupMessages;

      const list = yield* reader.client("Sessions", { projects: [project] });
      assert.deepEqual(
        list.sessions.map((item) => item.title),
        Array.from({ length: 4 }, () => "<environment_context> is in my history"),
      );
    }),
  ),
);

test(
  "opening a session and searching still return the original setup text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project } = yield* setupMessages;

      const list = yield* reader.client("Sessions", { projects: [project] });

      assert(list.sessions[0]);

      const opened = yield* reader.client("Session", {
        session: list.sessions[0].session,
        window: { ordinal: 0, offset: 0 },
      });

      assert.match(opened.events[0], { ordinal: 0, event: { kind: "session", body: folder } });
      const setupHits = yield* reader.client("Search", { text: "Use pnpm." });
      assert.equal(setupHits.hits.length, 2);
    }),
  ),
);
