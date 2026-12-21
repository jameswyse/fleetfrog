import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approveClaude, setup, common, line, header, correction, usage } from "./testHistory.ts";

const restrictedMove = Effect.gen(function* () {
  const hub = yield* setup;

  const { history, machineId, owner, rpc, key, position, reader, editor, project, create } = hub;

  const claude = yield* approveClaude(hub);
  const middle = randomUUID();
  const end = randomUUID();
  yield* create(middle, editor.client, "remote:example.test/middle");
  yield* create(end, editor.client, "remote:example.test/end");
  const { session } = key;
  const user = line({ ...common, kind: "user", body: "Keep garden notes" });

  const stored = yield* history.append(machineId, {
    ...key,
    position,
    target: 4,
    pieces: [header, user, usage],
  });

  assert(stored._tag === "Position");
  assert.equal(
    (yield* history.append(machineId, {
      ...claude,
      position,
      target: 2,
      pieces: [header, user],
    }))._tag,
    "Position",
  );
  const { client, id } = reader;
  assert.match(yield* client("Usage", {}), [{ sessions: 2, project, input: 40 }]);

  const select = Effect.fnUntraced(function* (revision: number, projects: readonly string[]) {
    const saved = yield* rpc(owner, {
      _tag: "Update",
      id,
      revision,
      projects,
      historyRead: true,
      label: "Planner",
    });

    assert.equal(saved.outcome, "Success");
  });

  const move = Effect.fnUntraced(function* (from: string, to: string) {
    assert.equal(
      (yield* rpc(owner, { _tag: "Move", from, session, project: to })).outcome,
      "Success",
    );
  });

  yield* select(2, [project, end]);
  assert.equal((yield* client("Sessions", {})).sessions.length, 2);
  yield* move(project, middle);

  return {
    client,
    project,
    middle,
    session,
    history,
    machineId,
    key,
    stored,
    move,
    end,
    select,
    owner,
    rpc,
  };
});

test(
  "moving outside the grant hides previews, messages and cached usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, project, middle, session } = yield* restrictedMove;

      const visible = { tool: "claude-code", project } as const;
      assert.match(yield* client("Sessions", {}), {
        sessions: [{ ...visible, preview: "Keep garden notes" }],
        before: null,
      });
      assert.match(yield* client("Search", { text: "garden" }), {
        hits: [visible],
        before: null,
      });
      assert.match(yield* client("Usage", {}), [{ project, sessions: 1, unknown: 1 }]);
      assert.equal((yield* Effect.flip(client("Session", { session })))._tag, "Denied");
      assert.equal((yield* Effect.flip(client("Usage", { project: middle })))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(client("Search", { text: "garden", project: middle })))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(client("Sessions", { project: middle })))._tag, "Denied");
    }),
  ),
);

const returnedRecording = Effect.gen(function* () {
  const hub = yield* restrictedMove;
  const { middle, history, machineId, key, stored, move, end } = hub;

  const completed = yield* history.append(machineId, {
    ...key,
    position: stored.position,
    target: 4,
    pieces: [correction],
  });

  assert.equal(completed._tag, "Position");
  yield* move(middle, end);

  return hub;
});

test(
  "access to the destination alone does not reveal a recording that visited an excluded project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, end, session, select, middle } = yield* returnedRecording;

      assert.deepEqual(yield* client("Usage", { project: end }), []);
      assert.equal(
        (yield* Effect.flip(client("Session", { session, window: "latest" })))._tag,
        "Denied",
      );
      assert.deepEqual((yield* client("Search", { text: "Corrected" })).hits, []);
      yield* select(3, [middle, end]);
      assert.equal((yield* Effect.flip(client("Session", { session })))._tag, "Denied");
      assert.deepEqual((yield* client("Sessions", {})).sessions, []);
    }),
  ),
);

const restoredAccess = Effect.gen(function* () {
  const hub = yield* returnedRecording;
  const { client, project, middle, session, move, end, select } = hub;

  yield* select(3, [middle, end]);
  yield* move(end, project);
  yield* select(4, [project]);
  assert.equal((yield* Effect.flip(client("Session", { session })))._tag, "Denied");
  yield* select(5, [project, end, middle]);

  return hub;
});

test(
  "access to every visited project restores messages, usage and search results",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, project, session } = yield* restoredAccess;

      const page = yield* client("Session", { session });
      assert.match(page.events[3], { event: { body: "Corrected to revision two." } });
      assert.match(yield* client("Usage", {}), [
        { project, sessions: 2, incomplete: 0, input: 40 },
      ]);
      assert.match((yield* client("Search", { text: "Corrected" })).hits, [{ session, project }]);
    }),
  ),
);

test(
  "purging a moved session prevents reads even with access to every project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, owner, rpc, session } = yield* restoredAccess;

      assert.equal((yield* rpc(owner, { _tag: "Purge", session })).outcome, "Success");
      assert.equal((yield* Effect.flip(client("Session", { session })))._tag, "Denied");
    }),
  ),
);
