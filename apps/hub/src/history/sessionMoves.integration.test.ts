import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { folder, setup, common, line, header, call, counts, usage } from "./testHistory.ts";

const movedImport = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, owner, rpc, key, position, reader, editor, project, create } = hub;

  const destination = randomUUID();
  yield* create(destination, editor.client, "remote:example.test/lighting");
  const { session, source } = key;
  const result = line({ ...common, kind: "result", call: "one", body: "Pump ready" });
  const batch = { ...key, target: 4 };

  const first = yield* history.append(machineId, {
    ...batch,
    position,
    pieces: [header, usage, call, result.slice(0, 12)],
  });

  assert(first._tag === "Position");

  const { client } = reader;
  const countsBefore = yield* client("Usage", {});
  assert.match(countsBefore, [{ project, sessions: 1, ...counts, incomplete: 1 }]);

  const move = { _tag: "Move", session, from: project, project: destination };
  const response = yield* rpc(owner, move);

  return {
    ...hub,
    first,
    countsBefore,
    batch,
    result,
    session,
    source,
    client,
    move,
    response,
    destination,
  };
});

test(
  "retrying a move returns the same destination without redirecting the source",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        response,
        destination,
        project,
        session,
        rpc,
        owner,
        move,
        client,
        history,
        machineId,
        key,
        first,
        countsBefore,
      } = yield* movedImport;

      assert.equal(response.outcome, "Success");
      assert.deepEqual(response.value, {
        session,
        project: destination,
      });
      assert.equal((yield* rpc(owner, move)).outcome, "Success");
      assert.deepEqual(yield* client("Usage", { project }), []);
      assert.deepEqual(
        yield* client("Usage", { project: destination }),
        countsBefore.map((row) => ({ ...row, project: destination })),
      );

      assert.deepEqual(yield* history.position(machineId, key), first);
    }),
  ),
);

const finishedImport = Effect.gen(function* () {
  const hub = yield* movedImport;
  const { history, machineId, first, batch, result } = hub;

  const rest = { ...batch, position: first.position, pieces: [result.slice(12)] };
  const completed = yield* history.append(machineId, rest);
  assert.equal(completed._tag, "Position");
  assert.deepEqual(yield* history.append(machineId, rest), completed);

  return hub;
});

test(
  "resuming a moved import completes the pending call in the destination",
  liveEffect(() =>
    Effect.gen(function* () {
      const { session, source, client, destination, project, machineId } = yield* finishedImport;

      const page = yield* client("Session", { session });
      assert.match(page.session, {
        project: destination,
        importProject: project,
        source,
        machine: machineId,
        incomplete: false,
      });
      assert.equal(page.events[2]?.counterpart, 3);
      assert.equal(page.events[3]?.counterpart, 2);
    }),
  ),
);

test(
  "a moved session appears only under its destination in lists, searches and usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { session, source, client, destination, project } = yield* finishedImport;

      assert.deepEqual((yield* client("Sessions", { project })).sessions, []);
      assert.match((yield* client("Sessions", { project: destination })).sessions, [
        { session, project: destination, folder, source },
      ]);
      const query = { text: "Pump ready" };
      assert.deepEqual((yield* client("Search", { ...query, project })).hits, []);
      assert.match((yield* client("Search", { ...query, project: destination })).hits, [
        { session, project: destination, ordinal: 3 },
      ]);
      assert.match(yield* client("Usage", {}), [
        { project: destination, sessions: 1, ...counts, incomplete: 0 },
      ]);
    }),
  ),
);

test(
  "moving a recording home restores its original project totals",
  liveEffect(() =>
    Effect.gen(function* () {
      const { move, destination, project, rpc, owner, client, session } = yield* finishedImport;

      const back = { ...move, from: destination, project };
      assert.equal((yield* rpc(owner, back)).outcome, "Success");
      assert.match(yield* client("Usage", {}), [{ project, sessions: 1, ...counts }]);
      assert.match((yield* client("Session", { session })).session, {
        project,
        importProject: project,
      });
    }),
  ),
);

const moveTargets = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, editor, key, position, signIn, grant, create, project } = hub;

  const { session } = key;
  const first = randomUUID();
  const second = randomUUID();
  const outside = randomUUID();
  const other = yield* signIn("other");
  const stranger = yield* grant(other, "edit");
  yield* create(first, editor.client, "remote:example.test/first");
  yield* create(second, editor.client, "remote:example.test/second");
  yield* create(outside, stranger.client);

  const stored = yield* history.append(machineId, {
    ...key,
    position,
    target: 2,
    pieces: [header, usage],
  });

  assert.equal(stored._tag, "Position");
  const move = { _tag: "Move", session, from: project, project: first } as const;

  return { ...hub, session, first, other, move, outside, second };
});

test(
  "neither a reader nor an editor with history access can move a session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, session, project, first, editor, rpc, owner } = yield* moveTargets;

      assert.equal(
        (yield* Effect.flip(reader.client("Move", { session, from: project, project: first })))
          ._tag,
        "Denied",
      );
      const permitEditClient = { _tag: "Permit", grant: editor.id, read: true };
      assert.equal((yield* rpc(owner, permitEditClient)).outcome, "Success");
      assert.match((yield* editor.client("Session", { session })).session, { project });
      assert.equal(
        (yield* Effect.flip(editor.client("Move", { session, from: project, project: first })))
          ._tag,
        "Denied",
      );
    }),
  ),
);

test(
  "a move cannot cross project owners",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, other, move, outside } = yield* moveTargets;

      assert.equal((yield* rpc(owner, { ...move, project: outside })).outcome, "Denied");
      assert.equal((yield* rpc(other, { ...move, project: outside })).outcome, "Conflict");
    }),
  ),
);

const competingMoves = Effect.gen(function* () {
  const hub = yield* moveTargets;
  const { rpc, owner, move, second } = hub;

  const [one, two] = yield* Effect.all(
    [rpc(owner, move), rpc(owner, { ...move, project: second })],
    { concurrency: 2 },
  );

  return { ...hub, one, two };
});

test(
  "only one concurrent move from the same project succeeds",
  liveEffect(() =>
    Effect.gen(function* () {
      const { one, two, first, second, reader, session } = yield* competingMoves;

      assert.deepEqual([one.outcome, two.outcome].toSorted(), ["Conflict", "Success"]);
      const current = one.outcome === "Success" ? first : second;
      assert.match((yield* reader.client("Session", { session })).session, { project: current });
    }),
  ),
);

test(
  "a purge wins over a waiting move and blocks further imports",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        one,
        first,
        second,
        reader,
        session,
        project,
        rpc,
        owner,
        move,
        database,
        history,
        machineId,
        key,
      } = yield* competingMoves;

      const current = one.outcome === "Success" ? first : second;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, late] = yield* overlapWrites(
          sql`select purge_codex_session(owner,session) from history_sessions where session=${session}`,
          rpc(owner, { ...move, from: current, project }),
        );

        assert.equal(late.outcome, "Conflict");
      }).pipe(Effect.provide(database));
      assert.deepEqual(yield* reader.client("Usage", {}), []);
      assert.equal((yield* history.position(machineId, key))._tag, "Held");
    }),
  ),
);

const readyToMove = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, position, project, create, editor } = hub;

  const destination = randomUUID();
  yield* create(destination, editor.client, "remote:example.test/destination");
  const { session } = key;
  yield* history.append(machineId, { ...key, position, target: 1, pieces: [header] });
  const move = { _tag: "Move", session, from: project, project: destination } as const;

  return { ...hub, move };
});

test(
  "a dashboard session being revoked cannot move a recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, rpc, reader, move, database } = yield* readyToMove;
      const { session, from: project } = move;

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(sql`delete from dashboard_sessions`, rpc(owner, move)),
      ).pipe(Effect.provide(database));

      assert.equal(reply.outcome, "Denied");
      assert.match((yield* reader.client("Session", { session })).session, { project });
    }),
  ),
);

test(
  "signing out waits for a move that is already waiting for the recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, rpc, post: authPost, reader, move, database } = yield* readyToMove;
      const { session, project: destination } = move;

      const startLogout = yield* Deferred.make<void>();

      const logout = yield* Deferred.await(startLogout).pipe(
        Effect.andThen(authPost("/auth/logout", owner, {})),
        Effect.forkScoped,
      );

      const [, moved] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select 1 from history_sessions where session=${session} for update`,
          rpc(owner, move),
          Effect.gen(function* () {
            yield* Deferred.succeed(startLogout, undefined);

            const waiting = yield* Effect.race(
              Fiber.await(logout).pipe(Effect.as(false)),
              sql`select 1 from pg_locks move join pg_locks logout
                on move.pid = any(pg_blocking_pids(logout.pid))
                where not move.granted and not logout.granted
                  and pg_backend_pid() = any(pg_blocking_pids(move.pid))`.pipe(
                Effect.repeat({ until: (locks) => locks.length > 0 }),
                Effect.as(true),
              ),
            );

            assert(waiting);
          }),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(moved.outcome, "Success");
      assert.equal((yield* Fiber.join(logout)).status, 204);
      assert.equal((yield* rpc(owner, move)).outcome, "Denied");
      assert.match((yield* reader.client("Session", { session })).session, {
        project: destination,
      });
    }).pipe(Effect.scoped),
  ),
);
