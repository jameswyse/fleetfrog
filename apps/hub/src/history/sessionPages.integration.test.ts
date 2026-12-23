import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import {
  folder,
  setup,
  common,
  line,
  header,
  call,
  counts,
  readTokens,
  tokens,
} from "./testHistory.ts";

const hideNewerSession = Effect.fnUntraced(function* (hub: Effect.Success<typeof setup>) {
  const { history, machineId, owner, reader, key, position, project, create, rpc } = hub;
  const session = SessionId.make(randomUUID());
  const later = line({ ...common, kind: "session", body: folder, at: "2026-09-13T00:00:00Z" });

  const result = yield* history.append(machineId, {
    ...key,
    session,
    position,
    target: 2,
    pieces: [later, call],
  });

  assert.equal(result._tag, "Position");
  const other = randomUUID();
  yield* create(other);
  const move = { _tag: "Move", session, from: project, project: other };
  assert.equal((yield* rpc(owner, move)).outcome, "Success");
  assert.equal((yield* rpc(owner, { ...move, from: other, project })).outcome, "Success");

  const limit = {
    _tag: "Update",
    id: reader.id,
    revision: 2,
    label: "Planner",
    projects: [project],
    historyRead: true,
  };

  assert.equal((yield* rpc(owner, limit)).outcome, "Success");
});

const datedSessions = Effect.gen(function* () {
  const hub = yield* setup;
  const { database, history, machineId, project, key, position, owner, reader, rpc } = hub;

  const latest = "2026-09-12T01:23:45.678Z";
  const start = line({ ...common, at: latest, kind: "session", body: folder });

  const append = (session: string, piece: string) =>
    history.append(machineId, { ...key, session, position, target: 1, pieces: [piece] });

  assert.equal((yield* append(key.session, start))._tag, "Position");

  const sameDay = line({
    ...common,
    at: "2026-09-10T11:35:00.000Z",
    kind: "session",
    body: folder,
  });

  const appendCopies = Effect.fnUntraced(function* (count: number, piece: string) {
    const session = SessionId.make(randomUUID());
    assert.equal((yield* append(session, piece))._tag, "Position");
    const copies = Array.from({ length: count - 1 }, () => SessionId.make(randomUUID()));
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into history_sessions
          (owner,session,project,machine,repository,folder,events,target,started_at,active_at)
        select owner,copied,project,machine,repository,folder,events,target,started_at,active_at
        from history_sessions cross join unnest(${copies}::uuid[]) as copied
        where session=${session}`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,prompt,details)
        select owner,copied,ordinal,kind,body,prompt,details from history_events
        cross join unnest(${copies}::uuid[]) as copied where session=${session}`;

    return [session, ...copies];
  }, Effect.provide(database));

  const ids = yield* appendCopies(50, sameDay);
  const undated = yield* appendCopies(50, header);
  const partial = SessionId.make(randomUUID());

  assert.equal((yield* append(partial, header.slice(0, 8)))._tag, "Position");
  yield* hideNewerSession(hub);

  return { reader, project, key, latest, ids, undated, partial, owner, rpc };
});

test(
  "session pages keep recorded start order when the cursor session is purged",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, project, key, latest, ids, undated, partial, owner, rpc } =
        yield* datedSessions;

      const first = yield* reader.client("Sessions", { projects: [project] });
      assert.equal(first.sessions.length, 50);
      assert.match(first.sessions[0], { session: key.session, startedAt: latest });
      assert(first.before);
      const boundary = first.sessions.at(-1);
      assert(boundary);
      assert.equal(
        (yield* rpc(owner, { _tag: "Purge", session: boundary.session, otherCopies: 0 })).outcome,
        "Success",
      );

      const second = yield* reader.client("Sessions", {
        projects: [project],
        before: first.before,
      });

      assert(second.before);
      assert.equal(second.sessions.at(-1)?.startedAt, null);

      const third = yield* reader.client("Sessions", {
        projects: [project],
        before: second.before,
      });

      assert.equal(third.before, null);
      const all = [...first.sessions, ...second.sessions, ...third.sessions];
      assert.deepEqual(
        all.map(({ session }) => session).toSorted(),
        [key.session, ...ids, ...undated, partial].toSorted(),
      );
      assert(all.slice(1 + ids.length).every((item) => item.startedAt === null));
      assert.match(
        all.find((item) => item.session === partial),
        { startedAt: null, incomplete: true },
      );

      for (const item of third.sessions) {
        assert.equal(
          (yield* rpc(owner, { _tag: "Purge", session: item.session, otherCopies: 0 })).outcome,
          "Success",
        );
      }

      const lastPage = yield* reader.client("Sessions", {
        projects: [project],
        before: first.before,
      });

      assert.deepEqual(lastPage, { sessions: second.sessions, before: null });
    }),
  ),
);

test(
  "session lists hide projects outside the owner's account",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, rpc, signIn, project, history, machineId, key, position } = yield* setup;

      const result = yield* history.append(machineId, {
        ...key,
        position,
        target: 1,
        pieces: [header],
      });

      assert.equal(result._tag, "Position");
      const list = { _tag: "Sessions", projects: [project] };
      assert.match((yield* rpc(owner, list)).value, { sessions: [{ session: key.session }] });

      const other = yield* signIn("other");

      for (const response of [
        yield* rpc(other, list),
        yield* rpc(owner, { ...list, projects: [randomUUID()] }),
      ]) {
        assert.deepEqual(response.value, {
          sessions: [],
          before: null,
        });
      }
    }),
  ),
);

const repeatedHits = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, reader, key, position, project } = hub;

  const direct = line({
    ...common,
    at: "2026-06-03T10:00:00Z",
    kind: "usage",
    last: counts,
    total: counts,
    request: null,
  });

  const missing = line({ ...common, kind: "usage", last: counts, total: null, request: null });
  const pieces = [header, ...Array.from({ length: 51 }, () => call), direct, direct, missing];
  const start = { ...key, position, target: pieces.length, pieces };
  assert.equal((yield* history.append(machineId, start))._tag, "Position");
  const search = { text: "--revision=1", project };

  return { hub, reader, search, key };
});

test(
  "search continues after the fiftieth matching event without repeating hits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, reader, search, key } = yield* repeatedHits;

      assert.deepEqual(
        (yield* reader.client("Search", { ...search, project: randomUUID() })).hits,
        [],
      );
      yield* hideNewerSession(hub);
      const hits = yield* reader.client("Search", search);
      assert.equal(hits.hits.length, 50);
      assert.match(hits.hits[0], { session: key.session, ordinal: 1 });
      assert(hits.before);
      const rest = yield* reader.client("Search", { ...search, before: hits.before });
      assert.match(rest, { hits: [{ ordinal: 51 }], before: null });
    }),
  ),
);

test(
  "only the first page includes whole-session usage and counts a repeated total once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, reader, key } = yield* repeatedHits;

      const page = yield* reader.client("Session", { session: key.session });
      assert.equal(page.from, 50);
      const more = yield* reader.client("Session", { session: key.session, from: 50 });
      assert.match(yield* readTokens(hub, reader.client), [tokens]);
      assert.equal(more.from, null);
      assert.deepEqual(
        more.events.map((e) => e.ordinal),
        [50, 51, 52, 53, 54],
      );
      assert.equal(more.usage, undefined);
      assert.deepEqual(page.usage, { ...tokens, reported: true, unresolved: 1 });
    }),
  ),
);

test(
  "continuing a session or an event skips unreadable usage outside the page",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, reader, key } = yield* repeatedHits;

      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_events set details='{}' where session=${key.session} and kind='usage'`,
      ).pipe(Effect.provide(hub.database));

      const page = yield* reader.client("Session", {
        session: key.session,
        window: { ordinal: 0, offset: 1 },
      });

      assert.match(page.events[0], { ordinal: 0, event: { body: folder.slice(1) } });
      assert.equal(page.usage, undefined);

      const next = yield* reader.client("Session", {
        session: key.session,
        from: 20,
        window: { ordinal: 20, offset: 0 },
      });

      assert.equal(next.events[0]?.ordinal, 20);
      assert.equal(next.usage, undefined);
    }),
  ),
);
