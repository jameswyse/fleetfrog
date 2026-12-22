import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { setup, header, call, correction, tokens, usage } from "./testHistory.ts";

const resultBatch = Effect.gen(function* () {
  const hub = yield* setup;
  const { key, position } = hub;

  const text = "Result_50%\\end.ts";
  const search = { text };
  const read = { session: key.session };

  const start = {
    ...key,
    position,
    target: 6,
    pieces: [
      header,
      call,
      '{"kind":"result","call":"one","at":null,"turn":null,"model":null,"body":"',
    ],
  };

  return { ...hub, start, read, search, text };
});

test(
  "a different machine cannot start the import",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, history } = yield* resultBatch;

      assert.equal((yield* history.append(MachineId.make(randomUUID()), start))._tag, "Denied");
    }),
  ),
);

test(
  "replaying the first chunk preserves the import position and the unfinished result",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, start, reader, read } = yield* resultBatch;
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");
      assert.deepEqual(yield* history.append(machineId, start), first);

      const completed = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: ['after replay"}\n', correction, usage, usage],
      });

      assert(completed._tag === "Position");
      const page = yield* reader.client("Session", read);
      assert.match(page.events[2]?.event, { kind: "result", call: "one", body: "after replay" });
    }),
  ),
);

const partialResult = Effect.gen(function* () {
  const hub = yield* resultBatch;
  const { start, history, machineId } = hub;

  const first = yield* history.append(machineId, start);
  assert(first._tag === "Position");

  let checkpoint = first.position;

  for (let index = 0; index < 10; index++) {
    const part = yield* history.append(machineId, {
      ...start,
      position: checkpoint,
      pieces: ["🦋line ".repeat(400), "🦋line ".repeat(400)],
    });

    assert(part._tag === "Position");
    checkpoint = part.position;
  }

  const partial = yield* history.append(machineId, {
    ...start,
    position: checkpoint,
    pieces: ["Result_"],
  });

  assert(partial._tag === "Position");

  return { ...hub, partial };
});

test(
  "a partial result stays unsearchable and its call has no counterpart",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, read } = yield* partialResult;

      assert.deepEqual((yield* reader.client("Search", { text: "line" })).hits, []);
      const pending = yield* reader.client("Session", read);
      assert.equal(pending.session.incomplete, true);
      assert.equal(pending.events[1]?.counterpart, "missing");
    }),
  ),
);

const completeResult = Effect.gen(function* () {
  const hub = yield* partialResult;
  const { start, history, machineId, partial } = hub;

  const finish = {
    ...start,
    position: partial.position,
    pieces: ['50%\\\\end.ts"}\n', correction, usage, usage],
  };

  const done = yield* history.append(machineId, finish);
  assert(done._tag === "Position");

  return { ...hub, finish, done };
});

test(
  "replaying the final batch preserves the completed position and session totals",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, finish, done, reader, read } = yield* completeResult;
      assert.deepEqual(yield* history.append(machineId, finish), done);
      assert.deepEqual((yield* reader.client("Session", read)).usage, {
        ...tokens,
        reported: true,
        unresolved: 0,
      });
    }),
  ),
);

test(
  "edit access alone does not allow searching history",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, search } = yield* completeResult;

      assert.equal((yield* Effect.flip(editor.client("Search", search)))._tag, "Denied");
    }),
  ),
);

test(
  "a different owner cannot grant access to this recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, grant, permit, search, read } = yield* completeResult;

      const other = yield* signIn("other");
      const stranger = yield* grant(other, "edit");

      assert.equal((yield* rpc(other, permit)).outcome, "Denied");
      assert.equal((yield* rpc(other, { ...permit, grant: stranger.id })).outcome, "Success");
      assert.deepEqual((yield* stranger.client("Search", search)).hits, []);
      assert.equal((yield* Effect.flip(stranger.client("Session", read)))._tag, "Denied");
    }),
  ),
);

test(
  "search treats SQL wildcard characters literally across imported chunks",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, search, key } = yield* completeResult;

      const hits = yield* reader.client("Search", search);
      assert.match(hits.hits, [{ ordinal: 2, session: key.session, incomplete: false }]);
      const offset = hits.hits[0]?.offset;
      assert.equal(offset, 48000);

      assert.deepEqual((yield* reader.client("Search", { text: "ResultX50" })).hits, []);
    }),
  ),
);

test(
  "result windows use Unicode character offsets and stop at 8192 characters",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, read, text } = yield* completeResult;

      const windowed = yield* reader.client("Session", {
        ...read,
        window: { ordinal: 2, offset: 47999 },
      });

      assert.match(windowed.events[2], {
        counterpart: 1,
        length: 48000 + text.length,
        event: { body: " " + text },
      });

      const beginning = yield* reader.client("Session", {
        ...read,
        window: { ordinal: 2, offset: 0 },
      });

      const event = beginning.events[2]?.event;
      assert(event?.kind === "result");
      assert.equal(Array.from(event.body).length, 8192);
    }),
  ),
);

test(
  "a completed result joins the original call and leaves following events intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, read, text } = yield* completeResult;

      const page = yield* reader.client("Session", read);
      assert.equal(page.events[1]?.counterpart, 2);
      assert.match(page.events[1]?.event, { kind: "call", call: "one" });
      assert.match(page.events[2]?.event, {
        kind: "result",
        call: "one",
        body: "🦋line ".repeat(8000) + text,
      });
      assert.match(page.events[3]?.event, {
        kind: "assistant",
        body: "Corrected to revision two.",
      });
    }),
  ),
);

test(
  "duplicate usage events contribute once to session totals",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, read } = yield* completeResult;

      const page = yield* reader.client("Session", read);

      assert.deepEqual(page.usage, { ...tokens, reported: true, unresolved: 0 });
    }),
  ),
);

test(
  "withdrawing permission denies a previously authorised reader",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, permit, reader, read } = yield* completeResult;

      assert.equal((yield* rpc(owner, { ...permit, read: false })).outcome, "Success");
      assert.equal((yield* Effect.flip(reader.client("Session", read)))._tag, "Denied");
    }),
  ),
);
