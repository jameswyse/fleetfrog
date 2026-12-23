import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { setup, header, call, correction } from "./testHistory.ts";

const sharedSessionId = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, position, key, reader, rpc, owner, project, database } = hub;
  const session = SessionId.make("4e193cb5-6dfa-47aa-9b58-12c8ef42903b");
  const recorded = SessionId.make("50794e31-78df-8967-8f34-014d5bfaab9f");
  const codex = { ...key, session };
  const claude = { ...hub.claude, session };

  const first = yield* history.append(machineId, {
    ...codex,
    position,
    target: 2,
    pieces: [header, call],
  });

  assert.equal(first._tag, "Position");
  assert.deepEqual(yield* history.position(machineId, claude), { _tag: "Position", position });
  const batch = { ...claude, position, target: 2, pieces: [header, correction] };
  const saved = yield* history.append(machineId, batch);
  assert.equal(saved._tag, "Position");
  assert.deepEqual(yield* history.append(machineId, batch), saved);
  assert.deepEqual(yield* history.position(machineId, claude), saved);

  const client = reader.client;

  return {
    history,
    machineId,
    position,
    key,
    client,
    rpc,
    owner,
    project,
    database,
    recorded,
    session,
    codex,
    batch,
    first,
  };
});

test(
  "Codex and Claude recordings with the same native UUID have separate searchable sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, project, session, recorded } = yield* sharedSessionId;

      const listed = yield* client("Sessions", { projects: [project] });
      assert.equal(listed.sessions.length, 2);
      assert.match(
        listed.sessions.find((item) => item.session === recorded),
        { tool: "claude-code" },
      );
      assert.match(
        listed.sessions.find((item) => item.session === session),
        { tool: "codex" },
      );
      assert.match((yield* client("Search", { text: "Corrected" })).hits, [
        { tool: "claude-code", session: recorded },
      ]);
      const read = yield* client("Session", { session: recorded });
      assert.match(read.session, {
        tool: "claude-code",
        nativeSession: NativeSessionId.make(session),
        incomplete: false,
      });
    }),
  ),
);

test(
  "a colliding Codex UUID cannot overwrite the Claude recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, recorded, history, machineId, codex, position } = yield* sharedSessionId;

      const read = yield* client("Session", { session: recorded });

      const colliding = { ...codex, session: recorded };
      assert.equal(
        (yield* history.append(machineId, { ...colliding, position, pieces: [header], target: 4 }))
          ._tag,
        "Held",
      );
      assert.deepEqual(yield* client("Session", { session: recorded }), read);
    }),
  ),
);

test(
  "purging a Claude recording leaves the Codex recording with the same native UUID intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        history,
        machineId,
        client,
        rpc,
        owner,
        database,
        recorded,
        session,
        codex,
        batch,
        first,
      } = yield* sharedSessionId;

      const purge = yield* rpc(owner, { _tag: "Purge", session: recorded, otherCopies: 0 });
      assert.equal(purge.outcome, "Success");
      assert.match(purge.value, { session: recorded });
      assert.equal((yield* history.append(machineId, batch))._tag, "Held");
      assert.deepEqual((yield* client("Search", { text: "Corrected" })).hits, []);
      assert.match((yield* client("Search", { text: "--revision=1" })).hits, [
        { session, tool: "codex" },
      ]);
      assert.deepEqual(yield* history.position(machineId, codex), first);
      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          assert.deepEqual(
            yield* sql`select session,purge_codex_session(owner,session) is not null as purged_again
              from history_sessions where purged`,
            [{ session: recorded, purged_again: true }],
          );
          assert.deepEqual(
            yield* sql`select source_tool,source_session from history_sessions where purged`,
            [{ source_tool: null, source_session: null }],
          );
        }),
      ).pipe(Effect.provide(database));
    }),
  ),
);
