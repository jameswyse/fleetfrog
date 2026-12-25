import { Effect, Struct } from "effect";
import { assert, test } from "ubqtest";

import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "./testSessions.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const at = "2026-09-01T10:00:00.000Z";
const prompt = { kind: "user", at, body: "Plant the bulbs" };

const retitled = [
  prompt,
  {
    kind: "call",
    at,
    call: "one",
    name: "mcp__t3-code__t3_thread_update",
    body: JSON.stringify({ title: "Drain the pond" }),
  },
  { kind: "result", at, call: "one", body: JSON.stringify({ threadId: "pond" }) },
];

const titledLibrary = Effect.gen(function* () {
  const { reader, history, describer, machineId, ...library } = yield* sessionLibrary;

  return {
    ...library,
    machineId,
    save: (session: typeof SessionId.Type, title: string | null) =>
      history
        .titles(machineId, {
          tool: "codex",
          titles: [{ session: NativeSessionId.make(session), title }],
        })
        .pipe(Effect.andThen(describer.describeUnread)),
    titles: reader
      .client("Sessions", {})
      .pipe(Effect.map(({ sessions }) => sessions.map(Struct.get("title")))),
  };
});

test(
  "a session shows the title its agent saved until the agent removes it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, save, titles, machineId } = yield* titledLibrary;
      const [session] = yield* record([{ machine: machineId, at, events: [prompt] }]);
      assert.deepEqual(yield* titles, ["Plant the bulbs"]);

      for (const title of ["Spring bulbs", "Autumn bulbs"]) {
        yield* save(session, title);
        assert.deepEqual(yield* titles, [title]);
      }

      yield* save(session, null);
      assert.deepEqual(yield* titles, ["Plant the bulbs"]);
    }),
  ),
);

test(
  "a title given through an app stays ahead of the one the agent saved",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, save, titles, machineId } = yield* titledLibrary;
      const [session] = yield* record([{ machine: machineId, at, events: retitled }]);

      yield* save(session, "Spring bulbs");
      assert.deepEqual(yield* titles, ["Drain the pond"]);
    }),
  ),
);

test(
  "a machine can't title a session from another machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, save, titles } = yield* titledLibrary;
      const [session] = yield* record([{ at, events: [prompt] }]);

      yield* save(session, "Spring bulbs");
      assert.deepEqual(yield* titles, ["Plant the bulbs"]);
    }),
  ),
);
